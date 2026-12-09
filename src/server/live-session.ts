import { randomUUID } from "node:crypto";
import type {
  ApprovalAnswer,
  CallId,
  Config,
  ContentBlock,
  PermissionMode,
  StreamEvent,
} from "../core/types.js";
import { asSessionId } from "../core/types.js";
import { Session } from "../core/session.js";
import { AgentLoop } from "../core/loop.js";
import { applyProfile, PROVIDERS, switchProvider } from "../core/config.js";
import type { Provider } from "../core/types.js";
import { DeepSeekAdapter } from "../llm/deepseek.js";
import { buildSymbolMap } from "../core/symbols.js";
import type { JsonLineWriter } from "./protocol.js";

export type LiveSessionOptions = {
  cfg: Config;
  writer: JsonLineWriter;
  /** Session id to resume; otherwise a new session is created. */
  sessionId?: string;
  /** MCP tools and skill prompt sections supplied by the host. */
  extraTools?: ConstructorParameters<typeof AgentLoop>[2];
  promptSections?: string[];
};

type PendingApproval = {
  resolve: (answer: ApprovalAnswer) => void;
  timer?: NodeJS.Timeout;
};

/**
 * One live witness session: owns a Session + AgentLoop, maps RunInput hooks to
 * protocol notifications/requests, and serializes concurrent prompts.
 */
export class LiveSession {
  readonly id: string;
  private session: Session;
  private cfg: Config;
  private writer: JsonLineWriter;
  private extraTools: NonNullable<LiveSessionOptions["extraTools"]>;
  private promptSections: string[];
  private adapter?: DeepSeekAdapter;
  private running = false;
  private controller?: AbortController;
  private pendingApprovals = new Map<string, PendingApproval>();
  private steerQueue: string[] = [];
  private followQueue: string[] = [];
  private seq = 0;
  private replayed = false;

  constructor(opts: LiveSessionOptions) {
    this.cfg = opts.cfg;
    this.writer = opts.writer;
    this.extraTools = opts.extraTools ?? [];
    this.promptSections = opts.promptSections ?? [];
    this.session = opts.sessionId
      ? Session.resume(this.cfg, opts.sessionId)
      : Session.create(this.cfg);
    this.id = this.session.id as string;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Emit a protocol notification with a monotonic per-session seq. */
  private notify(method: string, params: Record<string, unknown> = {}): void {
    this.writer.notify(method, { sessionId: this.id, seq: ++this.seq, ...params });
  }

  private handleStreamEvent = (e: StreamEvent): void => {
    this.notify("session/update", { update: e });
  };

  /** Run one prompt. Only one run may be active per session. */
  async prompt(text: string, attachments?: ContentBlock[]): Promise<void> {
    if (this.running) {
      // A prompt sent while running is treated as a follow-up turn, matching
      // the CLI's steer/follow-up split without blocking the request.
      this.followQueue.push(text);
      this.notify("session/update", {
        update: { type: "notice", level: "info", message: "已排队到下一轮" },
      });
      return;
    }
    this.running = true;
    const controller = new AbortController();
    this.controller = controller;

    // Symbol map is a startup scan in the CLI; do it lazily per session here.
    if (this.cfg.symbolMap === undefined) {
      try {
        this.cfg = {
          ...this.cfg,
          symbolMap: await buildSymbolMap(this.cfg.workspaceRoot),
        };
      } catch {
        this.cfg = { ...this.cfg, symbolMap: "" };
      }
    }
    if (!this.adapter || this.adapter.cfg.apiKey !== this.cfg.apiKey) {
      this.adapter = new DeepSeekAdapter(this.cfg);
    }

    const loop = new AgentLoop(
      this.cfg,
      this.session,
      this.extraTools,
      this.promptSections,
      { adapter: this.adapter },
    );

    try {
      await loop.run({
        prompt: text,
        ...(attachments?.length ? { attachments } : {}),
        signal: controller.signal,
        requestAbort: () => controller.abort(),
        askApproval: (callId, name, reason) => this.askApproval(callId, name, reason),
        steering: () => this.steerQueue.shift(),
        followUp: () => this.followQueue.shift(),
        onEvent: this.handleStreamEvent,
      });
    } finally {
      this.running = false;
      this.controller = undefined;
      this.rejectAllApprovals("run ended before approval");
    }
  }

  /** Queue a mid-run steering message (next-step). */
  steer(text: string): void {
    this.steerQueue.push(text);
    this.notify("session/update", {
      update: { type: "notice", level: "info", message: "已插话到下一步" },
    });
  }

  cancel(): void {
    this.controller?.abort();
    this.rejectAllApprovals("cancelled");
    this.notify("session/update", {
      update: { type: "turn_end", turnId: "", reason: "aborted" },
    });
  }

  /** Ask the client to approve a tool call; resolves when JSON-RPC reply arrives. */
  private askApproval(
    callId: CallId,
    name: string,
    reason: string,
  ): Promise<ApprovalAnswer> {
    const id = `approval-${callId}-${randomUUID()}`;
    return new Promise<ApprovalAnswer>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(id);
        resolve({ decision: "decline" });
      }, 5 * 60 * 1000);
      this.pendingApprovals.set(id, { resolve, timer });
      this.writer.send({
        id,
        method: "session/request_permission",
        params: { sessionId: this.id, callId, name, reason },
      });
    });
  }

  /** True when this session is waiting on the given approval id. */
  ownsApproval(id: string): boolean {
    return this.pendingApprovals.has(id);
  }

  resolveApproval(id: string, answer: ApprovalAnswer): boolean {
    const p = this.pendingApprovals.get(id);
    if (!p) return false;
    if (p.timer) clearTimeout(p.timer);
    this.pendingApprovals.delete(id);
    p.resolve(answer);
    return true;
  }

  private rejectAllApprovals(reason: string): void {
    for (const [id, p] of this.pendingApprovals) {
      if (p.timer) clearTimeout(p.timer);
      p.resolve({ decision: "decline", feedback: reason });
    }
    this.pendingApprovals.clear();
  }

  /**
   * Replay the derived history as session/update notifications so a
   * resumed client can render the conversation. deriveMessages() already
   * applies compaction masks and rollbacks; tool results are re-paired
   * with their calls by id. Idempotent per LiveSession instance.
   */
  replayHistory(): void {
    if (this.replayed) return;
    this.replayed = true;

    const textOf = (content: string | ContentBlock[] | null): string => {
      if (!content) return "";
      if (typeof content === "string") return content;
      return content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("");
    };

    const messages = this.session.deriveMessages();
    const toolResults = new Map<string, string>();
    for (const m of messages) {
      if (m.role === "tool") {
        toolResults.set(
          String(m.tool_call_id),
          typeof m.content === "string" ? m.content : JSON.stringify(m.content),
        );
      }
    }

    for (const m of messages) {
      if (m.role === "user") {
        const text = textOf(m.content).trim();
        if (text) this.notify("session/update", { update: { type: "user_message", text } });
      } else if (m.role === "assistant") {
        if (m.reasoning_content) {
          this.notify("session/update", {
            update: { type: "reasoning_delta", delta: m.reasoning_content },
          });
        }
        const text = textOf(m.content ?? "");
        if (text) this.notify("session/update", { update: { type: "text_delta", delta: text } });
        for (const tc of m.tool_calls ?? []) {
          this.notify("session/update", {
            update: { type: "tool_start", callId: tc.id, name: tc.name, args: tc.arguments },
          });
          const summary = toolResults.get(String(tc.id)) ?? "";
          this.notify("session/update", {
            update: {
              type: "tool_end",
              callId: tc.id,
              ok: !/(^|\n)\s*(Error|error)[:\s]/.test(summary),
              summary: summary.slice(0, 2000),
              durationMs: 0,
            },
          });
        }
      }
    }
  }

  /** Switch the model for subsequent prompts (adapter rebuilt lazily). */
  setModel(model: string): void {
    if (model && model !== this.cfg.model) {
      this.cfg = { ...this.cfg, model };
      this.adapter = undefined;
    }
  }

  /** Switch the permission mode for subsequent prompts. */
  setPermission(mode: PermissionMode): void {
    if (mode !== this.cfg.permissionMode) {
      this.cfg = { ...this.cfg, permissionMode: mode };
    }
  }

  /**
   * Apply a client model selection: provider switch (re-deriving endpoint
   * and key per-provider), optional endpoint/key overrides, and reasoning
   * effort. A custom provider uses applyProfile with the client endpoint.
   * All fields are optional and validated; unknown providers are ignored.
   */
  applyModelSelection(sel: {
    model?: string;
    provider?: string;
    apiKey?: string;
    baseURL?: string;
    reasoningEffort?: string;
  }): void {
    let cfg = this.cfg;
    const prov = sel.provider;
    if (prov === "custom" && sel.baseURL && sel.model) {
      cfg = applyProfile(cfg, {
        name: "desktop-custom",
        provider: cfg.provider,
        baseURL: sel.baseURL,
        model: sel.model,
        apiKey: sel.apiKey,
      });
    } else if (prov && prov in PROVIDERS && prov !== cfg.provider) {
      cfg = switchProvider(cfg, prov as Provider, sel.model);
      if (sel.apiKey) cfg = { ...cfg, apiKey: sel.apiKey };
      if (sel.baseURL) {
        cfg = applyProfile(cfg, {
          name: "desktop-custom",
          provider: cfg.provider,
          baseURL: sel.baseURL,
          model: cfg.model,
          apiKey: cfg.apiKey,
        });
      }
    } else {
      if (sel.model && sel.model !== cfg.model) cfg = { ...cfg, model: sel.model };
      if (sel.apiKey) cfg = { ...cfg, apiKey: sel.apiKey };
      if (sel.baseURL) {
        cfg = applyProfile(cfg, {
          name: "desktop-custom",
          provider: cfg.provider,
          baseURL: sel.baseURL,
          model: cfg.model,
          apiKey: cfg.apiKey,
        });
      }
    }
    if (
      sel.reasoningEffort === "low" ||
      sel.reasoningEffort === "medium" ||
      sel.reasoningEffort === "high" ||
      sel.reasoningEffort === "max"
    ) {
      cfg = { ...cfg, reasoningEffort: sel.reasoningEffort };
    }
    if (cfg !== this.cfg) {
      this.cfg = cfg;
      this.adapter = undefined;
    }
  }

  /** Minimal session metadata for witness/session/list. */
  summary() {
    return {
      id: this.id,
      cwd: this.cfg.cwd,
      model: this.cfg.model,
      provider: this.cfg.provider,
      permissionMode: this.cfg.permissionMode,
      reasoningEffort: this.cfg.reasoningEffort,
      running: this.running,
    };
  }

  static fromConfig(opts: LiveSessionOptions): LiveSession {
    return new LiveSession(opts);
  }
}
