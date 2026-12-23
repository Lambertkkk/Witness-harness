import { createHash, randomUUID } from "node:crypto";
import OpenAI from "openai";
import type { Config, Message, ToolDef } from "../core/types.js";

/** OpenCode Go requires clients to identify themselves with their own UA
 *  (generic SDK names are treated as non-client traffic). */
const OPENCODE_GO_USER_AGENT = "witness-harness/0.2.0";
const OPENCODE_GO_CLIENT = "witness-harness";
import { requireApiKey } from "../core/config.js";
import { withIdleTimeout, StreamIdleTimeoutError } from "./stream-watchdog.js";
import {
  TRANSPORT_RETRY_DELAYS_MS,
  isBillingError,
  isRetryableHttpStatus,
  isRetryableTransportError,
  retryAfterMsFromError,
  retryDelayMs,
  sleepRetryDelay,
} from "./retry.js";

/**
 * Text placeholder substituted for an image block when the model is
 * known to be text-only (DSH's wire convention). The 8-hex sha256
 * prefix identifies the attachment without leaking its bytes into logs
 * or prompts the model would otherwise try to decode as text.
 */
export function imageOmittedPlaceholder(dataBase64: string): string {
  let digest = "";
  try {
    digest = createHash("sha256")
      .update(Buffer.from(dataBase64, "base64"))
      .digest("hex")
      .slice(0, 8);
  } catch {
    digest = "";
  }
  return `[image omitted because this model accepts text only; attachment sha256:${digest}]`;
}

export type LLMChunk =
  | { type: "text"; delta: string }
  | { type: "reasoning"; delta: string }
  | {
      type: "tool_calls";
      calls: { id: string; name: string; arguments: string }[];
    }
  /** ADR 0016: a SERVER-side web tool step (search / open_page / find_in_page
   *  / read_link). Purely informational for the UI — the server already ran it. */
  | {
      type: "server_tool";
      kind: string;
      action: string;
      detail: string;
    }
  /** finish_reason was 'length' (or 'incomplete'): output was truncated. */
  | { type: "truncated"; finishReason: string }
  | { type: "done"; finishReason: string | null };

export type LLMDone = {
  content: string | null;
  reasoningContent: string | undefined;
  toolCalls: { id: string; name: string; arguments: string }[];
  finishReason: string | null;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    prompt_tokens_details?: { cached_tokens?: number };
    /** DeepSeek's native cache-hit field (non-OpenAI shape). */
    prompt_cache_hit_tokens?: number;
  };
  /** Server-generated conversation title (ADR 0016, `title.enabled`). */
  title?: string;
};

/**
 * One DeepSeek request = one stream. Always terminates with a `done` chunk.
 *
 * DeepSeek specifics (docs/guides/thinking_mode):
 *  - thinking is enabled by default; control via reasoning_effort + extra_body.thinking
 *  - reasoning_content arrives as a delta sibling of content
 *  - when `tools` is present, ALL previous reasoning_content must be passed back
 *    verbatim (our deriveMessages() does this) or the API returns 400
 *  - temperature / presence_penalty / frequency_penalty are ignored in thinking mode
 */
export class DeepSeekAdapter {
  private client: OpenAI;
  /** Optional hook for retry progress (wired by AgentLoop to the TUI). */
  onRetry?: (
    attempt: number,
    maxRetries: number,
    delayMs: number,
    status?: number,
  ) => void;
  /** Backoff schedule shared with TraeAdapter (src/llm/retry.ts).
   *  Mutable so tests can shrink it to milliseconds. */
  retryDelaysMs: readonly number[] = TRANSPORT_RETRY_DELAYS_MS;
  /** Called when webMode=builtin but thinking is off, so server tools can't be
   *  declared (live-verified API constraint). Lets the UI warn once. */
  onBuiltinUnavailable?: () => void;

  constructor(
    public readonly cfg: Config,
    opts: { sessionId?: string } = {},
  ) {
    requireApiKey(cfg);
    // OpenCode Go hard-requires a stable per-conversation session header on
    // every chat request (HTTP 400 without it). Keep one id per conversation
    // so routing + prompt cache stay consistent across adapter rebuilds.
    const opencodeGoHeaders =
      cfg.provider === "opencode-go"
        ? {
            "User-Agent": OPENCODE_GO_USER_AGENT,
            "x-opencode-client": OPENCODE_GO_CLIENT,
            "x-opencode-session":
              opts.sessionId && opts.sessionId.trim()
                ? opts.sessionId
                : `ses_${randomUUID()}`,
          }
        : undefined;
    // ADR 0045: the SDK retries 429/5xx internally by default. Combined with
    // our own 3-attempt loop that meant up to 12 requests and two competing
    // backoffs. Keep retry policy in ONE place.
    this.client = new OpenAI({
      apiKey: cfg.apiKey,
      baseURL: cfg.baseURL,
      maxRetries: 0,
      timeout: cfg.streamIdleTimeoutMs,
      ...(opencodeGoHeaders ? { defaultHeaders: opencodeGoHeaders } : {}),
    });
  }

  private toWireTools(
    tools: ToolDef[],
  ): OpenAI.Chat.ChatCompletionFunctionTool[] {
    return tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters:
          t.parameters as OpenAI.Chat.ChatCompletionFunctionTool["function"]["parameters"],
      },
    }));
  }

  private toolNameFor(messages: Message[], callId: string): string | undefined {
    // Walk backwards to the assistant message that declared this call.
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role === "assistant" && m.tool_calls) {
        const hit = m.tool_calls.find((c) => (c.id as string) === callId);
        if (hit) return hit.name;
      }
    }
    return undefined;
  }

  private toWireMessages(
    messages: Message[],
    includeReasoning = true,
  ): OpenAI.Chat.ChatCompletionMessageParam[] {
    return messages.map((m) => {
      switch (m.role) {
        case "system":
          return {
            role: "system",
            content: m.content,
          } as OpenAI.Chat.ChatCompletionSystemMessageParam;
        case "user":
          return {
            role: "user",
            content: Array.isArray(m.content)
              ? m.content.map((b) => {
                  if (b.type === "file") {
                    return { type: "file", file_id: b.file_id };
                  }
                  if (b.type === "image") {
                    if (this.cfg.supportsImages === false) {
                      return { type: "text", text: imageOmittedPlaceholder(b.data) };
                    }
                    return {
                      type: "image_url",
                      image_url: { url: `data:${b.mimeType};base64,${b.data}` },
                    };
                  }
                  return b;
                })
              : m.content,
          } as unknown as OpenAI.Chat.ChatCompletionUserMessageParam;
        case "tool": {
          // LongCat requires the originating tool name on tool-result messages
          // (or it errors: "Cannot resolve tool name for tool_call_id").
          // DeepSeek ignores this extra field. Resolved from the preceding
          // assistant message's tool_calls.
          const name = this.toolNameFor(messages, m.tool_call_id as string);
          const base: Record<string, unknown> = {
            role: "tool",
            tool_call_id: m.tool_call_id as string,
            content: Array.isArray(m.content)
              ? m.content.map((b) => {
                  if (b.type === "image") {
                    return this.cfg.supportsImages === false
                      ? { type: "text", text: imageOmittedPlaceholder(b.data) }
                      : {
                          type: "image_url",
                          image_url: { url: `data:${b.mimeType};base64,${b.data}` },
                        };
                  }
                  return b;
                })
              : m.content,
          };
          if (name) base["name"] = name;
          return base as unknown as OpenAI.Chat.ChatCompletionToolMessageParam;
        }
        case "assistant": {
          const base: Record<string, unknown> = {
            role: "assistant",
            content: m.content ?? null,
          };
          // ADR 0045: only echo reasoning when the current request also has
          // thinking enabled. Sending reasoning_content alongside
          // thinking:disabled (or to a strict OpenAI-compatible gateway)
          // causes 400 on many providers.
          // NOTE: an earlier wire-side optimization dropped
          // reasoning_content for messages WITHOUT tool_calls, but
          // DeepSeek's rule is request-level ("when tools are
          // present, ALL historical reasoning_content must be echoed
          // back"), not per-message — dropping risks 400s and
          // thinking-continuity loss. Reverted: echo whenever
          // thinking is on. Context growth is handled by compaction
          // (which masks whole regions), not per-message drops.
          if (includeReasoning && m.reasoning_content !== undefined)
            base["reasoning_content"] = m.reasoning_content;
          if (m.tool_calls?.length) {
            base["tool_calls"] = m.tool_calls.map((c) => ({
              id: c.id as string,
              type: "function",
              function: { name: c.name, arguments: c.arguments },
            }));
          }
          return base as unknown as OpenAI.Chat.ChatCompletionAssistantMessageParam;
        }
      }
    });
  }

  async *stream(
    messages: Message[],
    tools: ToolDef[],
    signal: AbortSignal,
    overrides?: {
      thinking?: boolean;
      reasoningEffort?: "low" | "medium" | "high" | "max" | "none";
    },
  ): AsyncGenerator<LLMChunk, LLMDone, void> {
    const maxRetries = this.retryDelaysMs.length;
    let lastErr: Error | undefined;
    let yieldedAny = false;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const gen = this.streamOnce(messages, tools, signal, overrides);
        while (true) {
          const next = await gen.next();
          if (next.done) return next.value;
          yieldedAny = true;
          yield next.value;
        }
      } catch (err: any) {
        // If tokens were already emitted downstream, retrying from token 0 would
        // duplicate reasoning/content in logs and TUI. Fail closed immediately.
        if (yieldedAny) throw err;
        if (signal.aborted) throw err;
        // M7: billing/quota rejections (incl. quota-shaped 429s) never
        // heal by resending — fail fast with the classified advice.
        if (isBillingError(err)) throw err;
        lastErr = err;
        // ADR 0027: an idle timeout is often a transient stall (proxy, cold
        // start, very long TTFT), not a dead endpoint. Retry it ONCE, then give
        // up — retrying it on every attempt would multiply a 180s wait by four.
        const idleTimeout = err instanceof StreamIdleTimeoutError;
        if (idleTimeout && attempt >= 1) throw err;
        // Shared policy (retry.ts): transient transport failures (the
        // code may hide in err.cause under undici / the SDK's
        // APIConnectionError) and 408/429/5xx retry; 402/401/400 etc.
        // fail fast — retrying them only burns the turn's budget.
        const isRetryable =
          idleTimeout ||
          isRetryableHttpStatus(err?.status) ||
          isRetryableTransportError(err) ||
          err?.message?.includes("overloaded") ||
          err?.message?.includes("rate limit");
        if (!isRetryable || attempt === maxRetries) throw err;
        const backoff = retryDelayMs(attempt + 1, this.retryDelaysMs);
        // M7: honor server Retry-After here too (previously Trae-only),
        // capped at the last backoff step so a hostile/absurd header
        // can't park the turn.
        const cap =
          this.retryDelaysMs[this.retryDelaysMs.length - 1] ?? backoff;
        const delay = Math.min(
          Math.max(backoff, retryAfterMsFromError(err) ?? 0),
          cap,
        );
        // Tell the UI we're backing off, otherwise the TUI looks frozen for up
        // to 8 seconds with no feedback.
        this.onRetry?.(attempt + 1, maxRetries, delay, err?.status);
        if (await sleepRetryDelay(delay, signal)) throw err;
      }
    }
    throw lastErr ?? new Error("stream failed after retries");
  }

  private async *streamOnce(
    messages: Message[],
    tools: ToolDef[],
    signal: AbortSignal,
    overrides?: {
      thinking?: boolean;
      reasoningEffort?: "low" | "medium" | "high" | "max" | "none";
    },
  ): AsyncGenerator<LLMChunk, LLMDone, void> {
    const activeThinking = overrides?.thinking ?? this.cfg.thinking;
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: this.toWireMessages(messages, activeThinking),
      tools: this.toWireTools(tools),
      stream: true,
      // ADR 0045: OpenAI-compatible endpoints only include usage on the final
      // stream chunk when asked. Without this, /status and compaction never
      // see real prompt_tokens on custom providers.
      stream_options: { include_usage: true },
    };

    // ADR 0016: in "builtin" mode declare DeepSeek's SERVER-SIDE web tools.
    // The model decides when to search; the server executes it, so no client
    // round-trip is needed.
    //
    // LIVE-VERIFIED CONSTRAINT (not in the docs): client function tools may
    // ONLY be combined with `deepseek_web_search` in THINKING mode. With
    // thinking disabled the API returns 400:
    //   "tools: client tools can only be used together with
    //    `deepseek_web_search`, ... in thinking mode"
    // So in non-thinking mode we must NOT declare the server tools; witness
    // still has its client-side tools, and webMode stays "tools" for those
    // users. Handled here so a misconfiguration degrades instead of 400-ing.
    const canUseBuiltin =
      this.cfg.webMode === "builtin" &&
      this.cfg.supportsWebTools &&
      activeThinking;
    if (canUseBuiltin) {
      const wire = body["tools"] as unknown[];
      wire.push({ type: "deepseek_web_search", name: "deepseek_web_search" });
      wire.push({ type: "deepseek_read_url", name: "deepseek_read_url" });
      if (this.cfg.requestTitle) body["title"] = { enabled: true };
    } else if (this.cfg.webMode === "builtin" && !activeThinking) {
      // Surface the downgrade once per request so it is never silent.
      this.onBuiltinUnavailable?.();
    }
    // `thinking` is a TOP-LEVEL field in the JS SDK (Python's `extra_body` is
    // not needed here). Both DeepSeek and LongCat-2.5 use this shape.
    // Verified: DeepSeek https://api-docs.deepseek.com/api/create-chat-completion
    //           LongCat  https://longcat.chat/platform/docs/zh/api/chat
    body["thinking"] = activeThinking
      ? { type: "enabled" }
      : { type: "disabled" };
    // DeepSeek honors reasoning_effort; LongCat explicitly IGNORES it (official
    // FAQ +实测：传 none 仍思考). Sending it would only mislead the logs.
    if (this.cfg.supportsReasoningEffort) {
      const effort = overrides?.reasoningEffort ?? this.cfg.reasoningEffort;
      body["reasoning_effort"] = activeThinking
        ? // Only DeepSeek accepts "max"; other providers clamp to "high".
          this.cfg.provider === "deepseek" || effort !== "max" ? effort : "high"
        : "none";
    }

    let content = "";
    let reasoning = "";
    const callAcc = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();
    let finishReason: string | null = null;
    let usage: LLMDone["usage"];
    let conversationTitle: string | undefined;
    const thinkingEnabled = activeThinking;

    // Combine the caller's signal with an internal one the idle watchdog can
    // abort, so a stalled SSE connection is actually torn down (not just
    // reported). Without this the `for await` would hang forever.
    const idleController = new AbortController();
    const onCallerAbort = () => idleController.abort();
    signal.addEventListener("abort", onCallerAbort, { once: true });
    const combined = idleController.signal;

    // ADR 0023: the idle watchdog must also cover the CONNECT + HEADERS phase.
    // Real sessions hung forever right after `request/header` when a server
    // accepted the connection but never replied: `await create(...)` sat
    // outside any timeout and the run went silent ("运行到一半就没下文").
    let fetchTimer: ReturnType<typeof setTimeout> | undefined;
    const fetchIdle = new Promise<never>((_, reject) => {
      fetchTimer = setTimeout(() => {
        idleController.abort();
        reject(new StreamIdleTimeoutError(this.cfg.streamIdleTimeoutMs));
      }, this.cfg.streamIdleTimeoutMs);
    });

    let stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>;
    const createReq = () =>
      (
        this.client.chat.completions.create as unknown as (
          b: Record<string, unknown>,
          o: { signal: AbortSignal },
        ) => Promise<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>>
      )(body, { signal: combined });

    try {
      try {
        stream = await Promise.race([createReq(), fetchIdle]);
      } catch (err: any) {
        // ADR 0036: Gateway 400 parameter fallback defense
        if (
          err?.status === 400 &&
          body["thinking"] &&
          /unknown.*thinking|unsupported.*thinking|extra fields.*thinking/i.test(
            err?.message ?? "",
          )
        ) {
          delete body["thinking"];
          stream = await Promise.race([createReq(), fetchIdle]);
        } else if (
          err?.status === 400 &&
          body["stream_options"] &&
          /stream_options|include_usage|unknown.*field|extra fields/i.test(
            err?.message ?? "",
          )
        ) {
          delete body["stream_options"];
          stream = await Promise.race([createReq(), fetchIdle]);
        } else {
          throw err;
        }
      }
    } finally {
      clearTimeout(fetchTimer);
    }

    try {
      const watched = withIdleTimeout(
        stream as AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
        this.cfg.streamIdleTimeoutMs,
        () => idleController.abort(),
      );
      for await (const chunk of watched) {
        if (combined.aborted) break;
        // Usage arrives on a FINAL chunk whose `choices` is an empty array
        // (verified live on both DeepSeek and LongCat, with no stream_options).
        // Read it BEFORE the choice guard or every number is silently lost.
        const raw = chunk as any;
        if (raw.usage) usage = raw.usage;

        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const d = choice.delta as unknown as Record<string, unknown>;

        if (typeof d["content"] === "string" && d["content"]) {
          content += d["content"];
          yield { type: "text", delta: d["content"] };
        }
        if (
          thinkingEnabled &&
          typeof d["reasoning_content"] === "string" &&
          d["reasoning_content"]
        ) {
          reasoning += d["reasoning_content"];
          yield { type: "reasoning", delta: d["reasoning_content"] };
        }
        const tcs = d["tool_calls"] as
          | {
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }[]
          | undefined;
        if (tcs) {
          for (const tc of tcs) {
            // ADR 0045: some gateways omit `index`; without a fallback every
            // parallel call merged into one. Use insertion order as identity.
            const idx = typeof tc.index === "number" ? tc.index : callAcc.size;
            const cur = callAcc.get(idx) ?? {
              id: "",
              name: "",
              arguments: "",
            };
            if (tc.id) cur.id = tc.id;
            // Some proxies repeat the full name on every delta; only append
            // when it is a genuine fragment (current name is still empty).
            if (tc.function?.name)
              cur.name = cur.name ? cur.name : tc.function.name;
            if (tc.function?.arguments) cur.arguments += tc.function.arguments;
            callAcc.set(idx, cur);
          }
        }
        // ADR 0016: server-side web tool steps. Shape (verified live):
        //   delta.server_tool_calls[0].calls[] = { type, kind, action, sources }
        const stc = d["server_tool_calls"] as
          | {
              calls?: {
                type?: string;
                kind?: string;
                action?: {
                  type?: string;
                  queries?: string[];
                  url?: string;
                  pattern?: string;
                };
                sources?: { url?: string; title?: string }[];
              }[];
            }[]
          | undefined;
        if (stc) {
          for (const grp of stc) {
            for (const call of grp.calls ?? []) {
              const kind = call.kind ?? "search";
              const action = call.action?.type ?? "search";
              const detail =
                call.action?.queries?.join(" / ") ??
                call.action?.url ??
                call.action?.pattern ??
                call.sources?.[0]?.url ??
                "";
              yield {
                type: "server_tool",
                kind,
                action,
                detail: String(detail).slice(0, 200),
              };
            }
          }
        }

        // ADR 0016: conversation title (only when `title.enabled` was sent).
        const t = (choice.delta as any)?.title ?? (choice as any).title;
        if (typeof t === "string" && t.trim()) conversationTitle = t.trim();

        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
    } finally {
      signal.removeEventListener("abort", onCallerAbort);
      idleController.abort();
    }

    const calls = [...callAcc.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, v]) => ({
        id: v.id || `call_${Math.random().toString(36).slice(2)}`,
        name: v.name,
        arguments: v.arguments || "{}",
      }));

    if (calls.length) yield { type: "tool_calls", calls };
    // ADR 0005: surface truncation explicitly instead of silently swallowing it.
    // 'length' = Chat Completions hit max_tokens; 'incomplete'/'content_filter'
    // are the equivalent non-clean stops on other endpoints.
    if (
      finishReason &&
      ["length", "incomplete", "content_filter"].includes(finishReason)
    ) {
      yield { type: "truncated", finishReason };
    }
    yield { type: "done", finishReason };

    return {
      content: content || null,
      reasoningContent: thinkingEnabled && reasoning ? reasoning : undefined,
      toolCalls: calls,
      finishReason,
      usage,
      ...(conversationTitle ? { title: conversationTitle } : {}),
    };
  }
}
