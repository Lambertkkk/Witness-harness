/**
 * WorkBuddy (CN, copilot.tencent.com) chat adapter.
 *
 * Modeled on the wire behavior of DSH's dsh-connect-workbuddy plugin
 * (its conservative profile): POST /v2/chat/completions with the CLI
 * channel identity (UA, Origin/Referer, X-Requested-With), the
 * user/enterprise/domain header block (with the official client's
 * X-No-* forms when a value is absent), X-Product: SaaS, and the
 * conversation-identity triple the gateway requires. The body forces
 * stream:true, guarantees a leading system message, and never sends
 * tool_choice / stream_options / thinking fields the gateway rejects.
 *
 * Credentials come from the local WorkBuddy login (DSH vault): the
 * access token expires on its own, so the adapter proactively refreshes
 * when the JWT is about to expire and reactively refreshes once on a
 * session-dead response (401 / "Offline user session not found" /
 * code 12153) via POST /v2/plugin/auth/token/refresh with the
 * X-Refresh-Token header, persisting rotated tokens back to the vault
 * file. Refresh tokens are never sent on chat requests.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { Config, Message, ToolDef } from "../core/types.js";
import {
  DeepSeekAdapter,
  imageOmittedPlaceholder,
  type LLMChunk,
  type LLMDone,
} from "./deepseek.js";

export interface WorkbuddyCredentialSource {
  refreshToken?: string;
  /** Vault file to persist rotated tokens into (JSON). */
  authFile?: string;
  /** Dotted JSON paths inside the vault file. */
  accessField?: string;
  refreshField?: string;
  enterpriseId?: string;
  domain?: string;
}

const CLIENT_UA = "CLI/2.63.2 CodeBuddy/2.63.2";
const FALLBACK_HOSTS = ["https://wb.tencentbuddy.com"];

function jwtClaims(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1] ?? "";
    const json = Buffer.from(
      part.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const nested = parsed["data"];
    return typeof nested === "object" && nested !== null
      ? { ...parsed, ...(nested as Record<string, unknown>) }
      : parsed;
  } catch {
    return {};
  }
}

function setDotted(root: Record<string, unknown>, dottedPath: string, value: unknown): void {
  const parts = dottedPath.split(".");
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    const next = cur[key];
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = value;
}

function sessionDead(status: number, body: string): boolean {
  return (
    status === 401 ||
    body.includes("Offline user session not found") ||
    body.includes("12153")
  );
}

export class WorkbuddyAdapter extends DeepSeekAdapter {
  private accessToken: string;
  private refreshAttempted = false;

  constructor(
    cfg: Config,
    private source: WorkbuddyCredentialSource = {},
  ) {
    super(cfg);
    this.accessToken = cfg.apiKey;
  }

  /** Gateway origin: manifest baseURL may carry the OpenAI-style /v2. */
  private chatOrigin(): string {
    const base = this.cfg.baseURL.replace(/\/+$/, "");
    return base.endsWith("/v2") ? base.slice(0, -3) : base;
  }

  private identity(): { uid: string; enterpriseId: string; domain: string } {
    const claims = jwtClaims(this.accessToken);
    const str = (...keys: string[]): string => {
      for (const k of keys) {
        const v = claims[k];
        if (typeof v === "string" && v) return v;
      }
      return "";
    };
    return {
      uid: str("sub", "uid", "user_id", "id"),
      enterpriseId: this.source.enterpriseId ?? str("enterprise_id", "enterpriseId", "ent_id"),
      domain: this.source.domain ?? str("domain"),
    };
  }

  private chatHeaders(): Record<string, string> {
    const { uid, enterpriseId, domain } = this.identity();
    return {
      Authorization: `Bearer ${this.accessToken}`,
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Origin: "https://www.workbuddy.cn",
      Referer: "https://www.workbuddy.cn/",
      "User-Agent": CLIENT_UA,
      ...(uid ? { "X-User-Id": uid } : { "X-No-User-Id": "1" }),
      ...(enterpriseId
        ? { "X-Enterprise-Id": enterpriseId, "X-Tenant-Id": enterpriseId }
        : { "X-No-Enterprise-Id": "1" }),
      ...(domain ? { "X-Domain": domain } : { "X-No-Department-Info": "1" }),
      "X-Product": "SaaS",
      "X-Conversation-ID": randomUUID(),
      "X-Conversation-Request-ID": randomUUID(),
      "X-Conversation-Message-ID": randomUUID(),
    };
  }

  private refreshHeaders(): Record<string, string> {
    const { enterpriseId } = this.identity();
    return {
      Accept: "application/json, text/plain, */*",
      "X-Requested-With": "XMLHttpRequest",
      Origin: "https://www.workbuddy.cn",
      Referer: "https://www.workbuddy.cn/",
      "User-Agent": CLIENT_UA,
      "X-Refresh-Token": this.source.refreshToken ?? "",
      "X-Auth-Refresh-Source": "workbuddy",
      ...(enterpriseId ? { "X-Enterprise-Id": enterpriseId } : {}),
    };
  }

  private tokenExpiringSoon(): boolean {
    const exp = jwtClaims(this.accessToken)["exp"];
    return typeof exp === "number" && exp * 1000 <= Date.now() + 60_000;
  }

  private persistVault(accessToken: string, refreshToken?: string, expiresInSec?: number): void {
    const { authFile, accessField, refreshField } = this.source;
    if (!authFile || !accessField) return;
    try {
      const doc = JSON.parse(readFileSync(authFile, "utf8")) as Record<string, unknown>;
      setDotted(doc, accessField, accessToken);
      if (refreshToken && refreshField) setDotted(doc, refreshField, refreshToken);
      if (typeof expiresInSec === "number" && expiresInSec > 0) {
        const expiresField = accessField.replace(/[^.]+$/, "expiresAt");
        setDotted(doc, expiresField, Math.floor(Date.now() / 1000) + expiresInSec);
      }
      writeFileSync(authFile, JSON.stringify(doc, null, 2) + "\n", "utf8");
    } catch {
      /* persistence is best-effort; the in-memory token still serves this run */
    }
  }

  /** Refresh the access token once; returns true when a new one landed. */
  private async refreshToken(): Promise<boolean> {
    if (!this.source.refreshToken) return false;
    try {
      const res = await fetch(`${this.chatOrigin()}/v2/plugin/auth/token/refresh`, {
        method: "POST",
        headers: this.refreshHeaders(),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (!res.ok) return false;
      const envelope = JSON.parse(text) as Record<string, unknown>;
      if (envelope["code"] !== undefined && envelope["code"] !== 0) return false;
      const data =
        typeof envelope["data"] === "object" && envelope["data"] !== null
          ? (envelope["data"] as Record<string, unknown>)
          : envelope;
      const accessToken = typeof data["accessToken"] === "string" ? data["accessToken"] : "";
      if (!accessToken) return false;
      this.accessToken = accessToken;
      const refreshToken =
        typeof data["refreshToken"] === "string" && data["refreshToken"]
          ? data["refreshToken"]
          : undefined;
      if (refreshToken) this.source.refreshToken = refreshToken;
      const expiresIn =
        typeof data["expiresIn"] === "number" && data["expiresIn"] > 0
          ? data["expiresIn"]
          : undefined;
      this.persistVault(accessToken, refreshToken, expiresIn);
      return true;
    } catch {
      return false;
    }
  }

  override async *stream(
    messages: Message[],
    tools: ToolDef[],
    signal: AbortSignal,
    overrides?: {
      thinking?: boolean;
      reasoningEffort?: "low" | "medium" | "high" | "max" | "none";
    },
  ): AsyncGenerator<LLMChunk, LLMDone, void> {
    const wire: Message[] = messages.map((m) => {
      // Runtime messages may carry the OpenAI "developer" role even though
      // the internal Message union has already canonicalized it away.
      const role = (m.role as string) === "developer" ? "system" : m.role;
      const out = { ...m, role } as Message;
      // reasoning_content is a DeepSeek-wire requirement; the WorkBuddy
      // gateway rejects unknown message fields, so it never goes out.
      delete (out as { reasoning_content?: string }).reasoning_content;
      if (Array.isArray(out.content)) {
        out.content = out.content.map((b) => {
          if (b.type !== "image") return b;
          if (this.cfg.supportsImages === false) {
            return { type: "text" as const, text: imageOmittedPlaceholder(b.data) };
          }
          return {
            type: "image_url",
            image_url: { url: `data:${b.mimeType};base64,${b.data}` },
          } as unknown as typeof b;
        });
      }
      // Internal flat tool_calls -> OpenAI nested function shape.
      if (role === "assistant") {
        const rec = out as unknown as Record<string, unknown>;
        const tcs = (
          m as { tool_calls?: Array<{ id: string; name: string; arguments: string }> }
        ).tool_calls;
        if (tcs?.length) {
          rec["tool_calls"] = tcs.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.arguments },
          }));
        } else {
          delete rec["tool_calls"];
        }
      }
      return out;
    });
    if (wire[0]?.role !== "system") {
      wire.unshift({ role: "system", content: "You are a helpful assistant." });
    }
    const effort = overrides?.reasoningEffort;
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: wire,
      stream: true,
      ...(tools.length
        ? {
            tools: tools.map((t) => ({
              type: "function",
              function: {
                name: t.name,
                ...(t.description ? { description: t.description } : {}),
                parameters: t.parameters ?? {},
              },
            })),
          }
        : {}),
      ...(effort && effort !== "none" ? { reasoning_effort: effort } : {}),
    };
    const bodyJson = JSON.stringify(body);

    // Proactive renewal: an access token that is about to expire would
    // otherwise fail mid-session with a session-dead response.
    if (this.source.refreshToken && this.tokenExpiringSoon()) {
      this.refreshAttempted = true;
      await this.refreshToken();
    }

    const idle = new AbortController();
    const onAbort = () => idle.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idle.abort(), this.cfg.streamIdleTimeoutMs);
    };

    const post = (origin: string): Promise<Response> => {
      armIdle();
      return fetch(`${origin}/v2/chat/completions`, {
        method: "POST",
        headers: this.chatHeaders(),
        body: bodyJson,
        signal: idle.signal,
      });
    };

    try {
      const primary = this.chatOrigin();
      const hosts = [primary];
      try {
        if (new URL(primary).hostname === "copilot.tencent.com") {
          hosts.push(...FALLBACK_HOSTS);
        }
      } catch {
        /* malformed baseURL surfaces as the transport error below */
      }

      let response: Response | undefined;
      let lastBody = "";
      let lastStatus = 0;
      let transportError: unknown;
      for (let h = 0; h < hosts.length && !response; h++) {
        const host = hosts[h]!;
        try {
          let res = await post(host);
          if (!res.ok) {
            const text = (await res.text()).slice(0, 4000);
            if (
              sessionDead(res.status, text) &&
              this.source.refreshToken &&
              !this.refreshAttempted
            ) {
              this.refreshAttempted = true;
              if (await this.refreshToken()) {
                res = await post(host);
                if (res.ok) {
                  response = res;
                  break;
                }
                lastBody = (await res.text()).slice(0, 4000);
                lastStatus = res.status;
                continue;
              }
            }
            lastBody = text;
            lastStatus = res.status;
            continue;
          }
          response = res;
        } catch (err) {
          // Transport failure (e.g. TLS SNI reset on the primary host):
          // the official client falls back to wb.tencentbuddy.com, so do we.
          transportError = err;
          if (signal.aborted) throw err;
        }
      }
      if (!response) {
        if (lastStatus > 0) {
          throw new Error(`WorkBuddy chat HTTP ${lastStatus}: ${lastBody.slice(0, 400)}`);
        }
        // Undici buries the root cause in err.cause (ECONNRESET,
        // ENOTFOUND, TLS errors…); a bare "fetch failed" is useless
        // for distinguishing network trouble from a gateway reset.
        const cause =
          transportError instanceof Error
            ? (transportError as { cause?: unknown }).cause
            : undefined;
        const detail =
          cause instanceof Error
            ? `${transportError instanceof Error ? transportError.message : ""} (${typeof (cause as unknown as { code?: unknown }).code === "string" ? `${(cause as unknown as { code: string }).code}: ` : ""}${cause.message})`
            : transportError instanceof Error
              ? transportError.message
              : String(transportError);
        throw new Error(
          `WorkBuddy chat transport error: ${detail}（模型 ${this.cfg.model} @ ${primary}）`,
        );
      }

      let content = "";
      let reasoning = "";
      const toolMap = new Map<number, { id: string; name: string; arguments: string }>();
      let finishReason: string | null = null;
      let usage: LLMDone["usage"];

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const handleLine = (line: string): LLMChunk[] => {
        if (!line.startsWith("data:")) return [];
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return [];
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return [];
        }
        const out: LLMChunk[] = [];
        if (typeof parsed["usage"] === "object" && parsed["usage"] !== null) {
          usage = parsed["usage"] as LLMDone["usage"];
        }
        const choices = Array.isArray(parsed["choices"]) ? parsed["choices"] : [];
        for (const raw of choices) {
          const choice = raw as Record<string, unknown>;
          const delta = (choice["delta"] ?? {}) as Record<string, unknown>;
          if (typeof delta["content"] === "string" && delta["content"]) {
            content += delta["content"];
            out.push({ type: "text", delta: delta["content"] });
          }
          if (
            typeof delta["reasoning_content"] === "string" &&
            delta["reasoning_content"]
          ) {
            reasoning += delta["reasoning_content"];
            out.push({ type: "reasoning", delta: delta["reasoning_content"] });
          }
          if (Array.isArray(delta["tool_calls"])) {
            for (const rawCall of delta["tool_calls"] as Array<Record<string, unknown>>) {
              const index =
                typeof rawCall["index"] === "number" ? rawCall["index"] : toolMap.size;
              const fn = (rawCall["function"] ?? {}) as Record<string, unknown>;
              const existing = toolMap.get(index) ?? { id: "", name: "", arguments: "" };
              if (typeof rawCall["id"] === "string") existing.id = rawCall["id"];
              if (typeof fn["name"] === "string") existing.name += fn["name"];
              if (typeof fn["arguments"] === "string") existing.arguments += fn["arguments"];
              toolMap.set(index, existing);
            }
          }
          if (typeof choice["finish_reason"] === "string") {
            finishReason = choice["finish_reason"];
          }
        }
        return out;
      };

      for (;;) {
        armIdle();
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          for (const chunk of handleLine(line)) yield chunk;
        }
      }
      if (buf.trim()) {
        for (const chunk of handleLine(buf.trim())) yield chunk;
      }

      const toolCalls = [...toolMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
        .filter((c) => c.name);
      return {
        content: content || null,
        reasoningContent: reasoning || undefined,
        toolCalls,
        finishReason,
        ...(usage ? { usage } : {}),
      };
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      signal.removeEventListener("abort", onAbort);
    }
  }
}
