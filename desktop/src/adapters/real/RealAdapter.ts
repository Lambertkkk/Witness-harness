import type {
  ApprovalDecision,
  DiffFile,
  FileAttachment,
  HarnessEvent,
} from "../../types/harness";
import type { HarnessAdapter } from "../types";

/**
 * Maps harness JSON-RPC traffic onto the UI event contract.
 *
 * The server speaks ACP-ish JSON-RPC (`session/update`, `session/request_permission`,
 * `witness/diff/list`). This file is the ONLY place that knows that shape; above
 * it the UI only sees HarnessEvent.
 */

type RpcMessage = {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
};

let seq = 0;
const nextDeltaId = (prefix: string) => `${prefix}-${++seq}`;

/**
 * Assembles consecutive deltas into whole messages.
 *
 * A streaming reply arrives as hundreds of `text_delta` notifications. If each
 * one got its own message id the reducer would treat every delta as a new
 * message and render one word per paragraph — so the id stays stable until
 * something genuinely interrupts the prose (a tool call, or a new turn).
 */
class MessageAssembler {
  private assistantId = nextDeltaId("a");
  private reasoningId = nextDeltaId("r");

  /** Called when anything breaks the current prose run. */
  rotate(): void {
    this.assistantId = nextDeltaId("a");
  }

  assistant(): string {
    return this.assistantId;
  }

  reasoning(): string {
    return this.reasoningId;
  }

  /** Distinct reasoning block per thinking run. */
  rotateReasoning(): void {
    this.reasoningId = nextDeltaId("r");
  }
}

/** Turn one `session/update` notification into zero or more UI events. */
export function mapUpdate(
  sessionId: string,
  update: Record<string, unknown>,
  at: number,
  ids: MessageAssembler,
): HarnessEvent[] {
  const t = String(update.type ?? "");
  const out: HarnessEvent[] = [];

  switch (t) {
    case "agent_start":
      ids.rotate();
      out.push({ type: "status_change", sessionId, status: "running", at });
      break;

    case "turn_start":
      ids.rotate();
      break;

    case "user_message": {
      // History replay (session/resume): one full user message per update.
      const text = String(update.text ?? "");
      if (text) {
        out.push({
          type: "message_delta",
          sessionId,
          messageId: `replay-user-${at}`,
          role: "user",
          channel: "text",
          delta: text,
          at,
        });
      }
      break;
    }

    case "text_delta":
      out.push({
        type: "message_delta",
        sessionId,
        messageId: ids.assistant(),
        role: "assistant",
        channel: "text",
        delta: String(update.delta ?? ""),
        at,
      });
      break;

    case "reasoning_delta":
      out.push({
        type: "message_delta",
        sessionId,
        messageId: ids.reasoning(),
        role: "assistant",
        channel: "reasoning",
        delta: String(update.delta ?? ""),
        at,
      });
      break;

    case "tool_start":
      // A tool call ends the current prose run; the next text is a new block.
      ids.rotate();
      ids.rotateReasoning();
      out.push({
        type: "tool_call_start",
        sessionId,
        callId: String(update.callId ?? ""),
        name: String(update.name ?? "tool"),
        args: String(update.args ?? ""),
        at,
      });
      break;

    case "tool_end":
      out.push({
        type: "tool_call_end",
        sessionId,
        callId: String(update.callId ?? ""),
        ok: update.ok === true,
        summary: String(update.summary ?? ""),
        durationMs: Number(update.durationMs ?? 0),
        at,
      });
      break;

    case "approval_request":
      break; // handled by the dedicated server request, which carries an id

    case "turn_end":
    case "agent_end": {
      const reason = String(update.reason ?? "completed");
      out.push({
        type: "status_change",
        sessionId,
        status: reason === "error" ? "failed" : "idle",
        at,
      });
      break;
    }

    case "failure":
    case "error":
      out.push({
        type: "error",
        sessionId,
        message: String(update.message ?? update.text ?? "unknown error"),
        advice: typeof update.advice === "string" ? update.advice : undefined,
        retryable: true,
        at,
      });
      break;

    case "notice":
      break;

    case "files_created":
      break;

    case "truncated":
      out.push({
        type: "error",
        sessionId,
        message: `输出被截断（${String(update.finishReason ?? "length")}）`,
        advice: "可以让模型分段输出，或减少单次任务范围。",
        retryable: true,
        at,
      });
      break;

    default:
      break;
  }
  return out;
}

/** Convert harness diff-service output into the UI model. */
export function mapDiff(raw: unknown): DiffFile[] {
  const files = (raw as { files?: unknown })?.files;
  if (!Array.isArray(files)) return [];
  return files.map((f) => {
    const o = f as { path?: string; status?: string; patch?: string };
    const patch = String(o.patch ?? "");
    let additions = 0;
    let deletions = 0;
    for (const line of patch.split(/\r?\n/)) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions++;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
    }
    const status = o.status;
    return {
      path: String(o.path ?? ""),
      status:
        status === "added" || status === "deleted" || status === "modified"
          ? status
          : "unknown",
      patch,
      additions,
      deletions,
    };
  });
}

/**
 * Real transport: newline-delimited JSON-RPC over Electron IPC to the harness
 * server child process.
 */
export class RealAdapter implements HarnessAdapter {
  readonly kind = "real" as const;

  private emit: ((e: HarnessEvent) => void) | null = null;
  private sessionId: string | null = null;
  private pending = new Map<string | number, (m: RpcMessage) => void>();
  private nextId = 1;
  private approvalIds = new Map<string, string>(); // callId -> rpc id
  private unlisten: (() => void) | null = null;
  private reconnectAttempts = 0;
  private stopped = false;
  /** Real PTY session id; created lazily when the terminal panel is first used. */
  private terminalId: string | null = null;
  private terminalPending = false;
  private ids = new MessageAssembler();

  start(emit: (e: HarnessEvent) => void): void {
    this.emit = emit;
    this.stopped = false;

    const bridge = window.witness;
    if (!bridge) {
      emit({
        type: "error",
        sessionId: "",
        message: "未检测到桌面桥接（window.witness）",
        advice: "RealAdapter 需要在 Electron 中运行；浏览器预览请切到 MockAdapter。",
        retryable: false,
        at: Date.now(),
      });
      return;
    }

    this.unlisten = bridge.onMessage((line: string) => this.onLine(line));
    void this.handshake();
  }

  stop(): void {
    this.stopped = true;
    // Release the server-side PTY so the shell does not outlive the client.
    if (this.terminalId) {
      window.witness?.send(
        JSON.stringify({
          id: this.nextId++,
          method: "terminal/close",
          params: { terminalId: this.terminalId },
        }),
      );
      this.terminalId = null;
    }
    this.unlisten?.();
    this.unlisten = null;
    // Settle outstanding requests so callers don't sit on a 15s timeout after
    // a transport swap; treat them as cancelled rather than hanging.
    for (const [, resolve] of this.pending) {
      resolve({ error: { code: -1, message: "adapter stopped" } });
    }
    this.pending.clear();
    this.emit = null;
  }

  /* ---------------- AdapterCommands ---------------- */

  sendPrompt(text: string, attachments: FileAttachment[]): void {
    if (!this.sessionId) return;
    // Optimistic local echo (mirrors MockAdapter): without it the user's
    // own bubble never renders in real mode — the server's turn_start
    // prompt is not mapped to a user node.
    this.emit?.({
      type: "message_delta",
      sessionId: this.sessionId,
      messageId: `m-user-${Date.now()}`,
      role: "user",
      channel: "text",
      delta: attachments.length
        ? `${text}\n\n(附带 ${attachments.map((a) => a.name).join(", ")})`
        : text,
      at: Date.now(),
    });
    const extra = attachments.length
      ? `\n\n附加上下文：${attachments.map((a) => a.path).join(", ")}`
      : "";
    // Model/permission selection lives in the store and is mirrored to
    // localStorage prefs; the transport reads it from there so it stays
    // independent of React state. The server applies both per prompt.
    const prefs = readStoredSelection();
    void this.request("session/prompt", {
      sessionId: this.sessionId,
      text: text + extra,
      ...(prefs.modelId ? { model: prefs.modelId } : {}),
      ...(prefs.providerId ? { provider: prefs.providerId } : {}),
      ...(prefs.permissionId ? { permission: prefs.permissionId } : {}),
      ...(prefs.reasoningId ? { reasoningEffort: prefs.reasoningId } : {}),
      ...(prefs.apiKey ? { apiKey: prefs.apiKey } : {}),
      ...(prefs.baseURL ? { baseURL: prefs.baseURL } : {}),
    });
  }

  cancel(): void {
    if (!this.sessionId) return;
    void this.request("session/cancel", { sessionId: this.sessionId });
  }

  decide(approvalId: string, decision: ApprovalDecision): void {
    const rpcId = this.approvalIds.get(approvalId);
    if (!rpcId) return;
    this.approvalIds.delete(approvalId);
    window.witness?.send(JSON.stringify({ id: rpcId, result: { decision } }));
    if (this.sessionId) {
      this.emit?.({
        type: "approval_resolved",
        sessionId: this.sessionId,
        approvalId,
        decision,
        at: Date.now(),
      });
    }
  }

  /**
   * Switch to another session: point subsequent updates at it BEFORE the
   * request (the server replays history as notifications that can arrive
   * ahead of the response), then resume server-side to load its context.
   */
  resumeSession(sessionId: string): void {
    if (!this.sessionId || sessionId === this.sessionId) return;
    const previous = this.sessionId;
    this.sessionId = sessionId;
    this.ids = new MessageAssembler();
    void this.request("session/resume", { sessionId }).then((m) => {
      if (m.error && this.sessionId === sessionId) {
        this.sessionId = previous;
        this.emit?.({
          type: "error",
          sessionId,
          message: `恢复会话失败：${m.error.message}`,
          advice: "会话文件可能已损坏或被移动。",
          retryable: true,
          at: Date.now(),
        });
      }
    });
  }

  async searchFiles(query: string): Promise<FileAttachment[]> {
    if (!window.witness) return [];
    const m = await this.request("witness/files/search", { query, limit: 20 });
    const files = (m.result as { files?: unknown } | undefined)?.files;
    if (!Array.isArray(files)) return [];
    return files.flatMap((raw) => {
      const o = raw as Record<string, unknown>;
      const path = String(o.path ?? "");
      if (!path) return [];
      return [
        {
          path,
          name: String(o.name ?? path.split("/").at(-1) ?? path),
          kind: o.kind === "folder" ? ("folder" as const) : ("file" as const),
        },
      ];
    });
  }

  async listFiles(): Promise<string[]> {
    if (!window.witness) return [];
    const m = await this.request("witness/files/list", {});
    const files = (m.result as { files?: unknown } | undefined)?.files;
    return Array.isArray(files) ? files.filter((f): f is string => typeof f === "string") : [];
  }

  async getGitBranch(): Promise<string | null> {
    if (!window.witness) return null;
    const m = await this.request("witness/git/branch", {});
    const branch = (m.result as { branch?: unknown } | undefined)?.branch;
    return typeof branch === "string" && branch ? branch : null;
  }

  refreshDiff(): void {
    if (!this.sessionId) return;
    void this.request("witness/diff/list", {}).then((m) => {
      if (!this.sessionId) return;
      this.emit?.({
        type: "diff_updated",
        sessionId: this.sessionId,
        files: mapDiff(m.result),
        at: Date.now(),
      });
    });
  }

  terminalInput(terminalId: string, data: string): void {
    if (!this.terminalId) {
      this.ensureTerminal();
      return;
    }
    void this.request("terminal/input", { terminalId: this.terminalId, data });
  }

  terminalResize(terminalId: string, cols: number, rows: number): void {
    if (!this.terminalId) return;
    void this.request("terminal/resize", { terminalId: this.terminalId, cols, rows });
  }

  /** Create the server-side PTY once, then announce it to the UI. */
  ensureTerminal(): void {
    if (this.terminalId || this.terminalPending) return;
    this.terminalPending = true;
    void this.request("terminal/create", { cols: 80, rows: 24 }).then((m) => {
      this.terminalPending = false;
      const result = m.result as { terminalId?: string } | undefined;
      if (!result?.terminalId) {
        // Keep the server's own message: "node-pty unavailable" is actionable,
        // a generic "rejected" is not.
        this.emit?.({
          type: "error",
          sessionId: this.sessionId ?? "",
          message: `终端启动失败：${m.error?.message ?? "未返回 terminalId"}`,
          advice: "服务器无法创建 PTY。确认 node-pty 已正确编译。",
          retryable: true,
          at: Date.now(),
        });
        return;
      }
      this.terminalId = result.terminalId;
      this.emit?.({
        type: "terminal_created",
        terminalId: result.terminalId,
        at: Date.now(),
      });
    });
  }

  /* ---------------- internals ---------------- */

  private async handshake(): Promise<void> {
    const emit = this.emit;
    if (!emit) return;
    emit({ type: "status_change", sessionId: "", status: "idle", at: Date.now() });

    const init = await this.request("initialize", {});
    if (init.error) {
      this.failHandshake(init.error.message);
      return;
    }

    // List existing sessions first (live + persisted on the server) so
    // recent tasks are visible after a restart, not just this run's.
    const listed = await this.request("session/list", {});
    const listedSessions = (
      listed.result as { sessions?: unknown[] } | undefined
    )?.sessions;
    if (Array.isArray(listedSessions)) {
      for (const raw of listedSessions) {
        const s = raw as Record<string, unknown>;
        const id = String(s.id ?? s.sessionId ?? "");
        if (!id) continue;
        const updated =
          typeof s.updatedAt === "string" ? Date.parse(s.updatedAt) : NaN;
        const cwd = String(s.cwd ?? "");
        emit({
          type: "session_created",
          sessionId: id,
          title:
            String(s.title || s.firstPrompt || "未命名会话").trim().slice(0, 60) ||
            "未命名会话",
          project: basename(cwd) || "workspace",
          cwd,
          model: String(s.model ?? "unknown"),
          at: Number.isFinite(updated) ? updated : Date.now(),
        });
      }
    }

    const created = await this.request("session/new", {});
    const result = created.result as
      | { sessionId?: string; cwd?: string; model?: string }
      | undefined;
    if (!result?.sessionId) {
      this.failHandshake("session/new 未返回 sessionId");
      return;
    }

    this.sessionId = result.sessionId;
    this.reconnectAttempts = 0;

    emit({
      type: "session_created",
      sessionId: result.sessionId,
      title: basename(result.cwd ?? "") || "新会话",
      project: basename(result.cwd ?? "") || "workspace",
      cwd: result.cwd ?? "",
      model: result.model ?? "unknown",
      at: Date.now(),
    });

    this.refreshDiff();
  }

  private failHandshake(message: string): void {
    this.emit?.({
      type: "error",
      sessionId: "",
      message,
      advice: "确认 harness server 已启动，或切回 MockAdapter 继续看界面。",
      retryable: true,
      at: Date.now(),
    });

    // Bounded backoff reconnect: 250 → 500 → 1000 → 2000 → 4000ms.
    if (this.stopped) return;
    if (this.reconnectAttempts >= 5) {
      this.emit?.({
        type: "error",
        sessionId: "",
        message: "多次重连失败",
        advice: "检查 `witness --server` 进程是否仍在运行。",
        retryable: true,
        at: Date.now(),
      });
      return;
    }
    const delay = 250 * Math.pow(2, this.reconnectAttempts++);
    setTimeout(() => {
      if (!this.stopped) void this.handshake();
    }, delay);
  }

  private request(method: string, params: unknown): Promise<RpcMessage> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      window.witness?.send(JSON.stringify({ id, method, params }));
      // Never hang the UI on a lost reply.
      setTimeout(() => {
        if (this.pending.delete(id)) resolve({ error: { code: -1, message: "timeout" } });
      }, 15000);
    });
  }

  private onLine(line: string): void {
    let msg: RpcMessage;
    try {
      msg = JSON.parse(line) as RpcMessage;
    } catch {
      return;
    }

    // Response to one of our requests.
    if (msg.id !== undefined && msg.method === undefined) {
      const cb = this.pending.get(msg.id);
      if (cb) {
        this.pending.delete(msg.id);
        cb(msg);
      }
      return;
    }

    const emit = this.emit;
    if (!emit || !this.sessionId) return;

    if (msg.method === "session/update") {
      const params = msg.params ?? {};
      const update = (params.update ?? {}) as Record<string, unknown>;
      for (const e of mapUpdate(this.sessionId, update, Date.now(), this.ids)) emit(e);

      // Mirror bash tool output into the terminal buffer.
      if (update.type === "tool_start" && update.name === "bash") {
        const args = String(update.args ?? "");
        const command = extractCommand(args);
        emit({
          type: "terminal_output",
          terminalId: "term-1",
          data: `\x1b[38;5;245m$ ${command}\x1b[0m\r\n`,
          at: Date.now(),
        });
      }
      if (update.type === "tool_end") {
        const summary = String(update.summary ?? "");
        if (summary) {
          emit({
            type: "terminal_output",
            terminalId: "term-1",
            data: `${summary}\r\n`,
            at: Date.now(),
          });
        }
      }
      return;
    }

    if (msg.method === "session/request_permission") {
      const params = msg.params ?? {};
      const callId = String(params.callId ?? "");
      const approvalId = `ap-${callId}`;
      this.approvalIds.set(approvalId, String(msg.id));
      const reason = String(params.reason ?? "");
      emit({
        type: "approval_request",
        sessionId: this.sessionId,
        approvalId,
        callId,
        toolName: String(params.name ?? "tool"),
        reason,
        danger: /rm |rmdir|del |git reset|git clean|drop |truncate/i.test(reason),
        at: Date.now(),
      });
      return;
    }

    if (msg.method === "terminal/output") {
      const params = msg.params ?? {};
      emit({
        type: "terminal_output",
        terminalId: String(params.terminalId ?? this.terminalId ?? "term-1"),
        data: String(params.data ?? ""),
        at: Date.now(),
      });
      return;
    }

    if (msg.method === "terminal/exit") {
      const params = msg.params ?? {};
      emit({
        type: "terminal_output",
        terminalId: String(params.terminalId ?? this.terminalId ?? "term-1"),
        data: `\r\n\x1b[38;5;245m[进程退出，code=${String(params.code ?? 0)}]\x1b[0m\r\n`,
        at: Date.now(),
      });
    }
  }
}

function basename(p: string): string {
  if (!p) return "";
  return p.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
}

/** Read the persisted model/provider/permission selection (store mirrors it here). */
function readStoredSelection(): {
  modelId?: string;
  providerId?: string;
  permissionId?: string;
  reasoningId?: string;
  baseURL?: string;
  apiKey?: string;
} {
  try {
    const raw = JSON.parse(localStorage.getItem("witness:prefs") ?? "{}") as {
      modelId?: unknown;
      providerId?: unknown;
      permissionId?: unknown;
      reasoningId?: unknown;
      providerBaseURL?: unknown;
    };
    const providerId = typeof raw.providerId === "string" ? raw.providerId : undefined;
    return {
      modelId: typeof raw.modelId === "string" ? raw.modelId : undefined,
      providerId,
      permissionId: typeof raw.permissionId === "string" ? raw.permissionId : undefined,
      reasoningId: typeof raw.reasoningId === "string" ? raw.reasoningId : undefined,
      baseURL:
        typeof raw.providerBaseURL === "string" && raw.providerBaseURL
          ? raw.providerBaseURL
          : undefined,
      apiKey: providerId
        ? (localStorage.getItem(`witness:api-key:${providerId}`) ?? undefined)
        : undefined,
    };
  } catch {
    return {};
  }
}

function extractCommand(argsJson: string): string {
  try {
    const parsed = JSON.parse(argsJson) as { command?: string };
    return parsed.command ?? argsJson;
  } catch {
    return argsJson;
  }
}
