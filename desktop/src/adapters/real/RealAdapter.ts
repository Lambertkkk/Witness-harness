import type {
  ApprovalDecision,
  DiffFile,
  FileAttachment,
  HarnessEvent,
} from "../../types/harness";
import type { HarnessAdapter, SessionSearchHit } from "../types";
import type {
  FileReadResult,
  McpListResult,
  McpServerSummary,
  PluginSummary,
  SkillSummary,
} from "../../types/harness";
import { effectiveSelection, readCachedPluginProviders } from "../../lib/customModels";
import { appendTerminalOutput, clearTerminalBuffer } from "../../lib/terminalStore";
import { parseUnifiedDiff } from "../../lib/diff";
import { getApiKey, type ApprovalRule } from "../../lib/models";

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
export class MessageAssembler {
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
      // Mid-run turns (steer/follow-up/budget continuations) also
      // report running: turn_end below no longer idles the session,
      // so without this the run clock vanished after the first turn.
      out.push({ type: "status_change", sessionId, status: "running", at });
      break;

    case "usage": {
      out.push({
        type: "usage",
        sessionId,
        inputTokens: Number(update.inputTokens ?? 0),
        outputTokens: Number(update.outputTokens ?? 0),
        cachedTokens: Number(update.cachedTokens ?? 0),
        ...(typeof update.firstTokenMs === "number" ? { firstTokenMs: update.firstTokenMs } : {}),
        at,
      });
      break;
    }

    case "files_created": {
      const paths = Array.isArray(update.paths)
        ? update.paths.filter((p): p is string => typeof p === "string" && p.length > 0)
        : [];
      if (paths.length) {
        out.push({ type: "files_created", sessionId, paths, at });
      }
      break;
    }

    case "todos": {
      const todos = Array.isArray(update.todos)
        ? update.todos.flatMap((t) => {
            const o = t as Record<string, unknown>;
            const content = String(o.content ?? "");
            return content
              ? [{ content, status: String(o.status ?? "pending") }]
              : [];
          })
        : [];
      out.push({ type: "todos_changed", sessionId, todos, at });
      break;
    }

    case "session_title": {
      // Server-generated session name after the first exchange.
      const title = String(update.title ?? "").trim();
      if (title) {
        out.push({ type: "session_title_changed", sessionId, title, at });
      }
      break;
    }

    case "user_message": {
      // History replay (session/resume): one full user message per update.
      // Images ride along as data URLs so sent pictures stay visible
      // in the transcript after a restart.
      const text = String(update.text ?? "");
      const rawImages = Array.isArray(update.images) ? update.images : [];
      const attachments = rawImages.flatMap((im, i) => {
        const o = im as Record<string, unknown>;
        const data = String(o.data ?? "");
        if (!data) return [];
        const mime = String(o.mimeType ?? "image/png");
        const ext = mime.includes("jpeg")
          ? "jpg"
          : mime.includes("webp")
            ? "webp"
            : mime.includes("gif")
              ? "gif"
              : "png";
        return [
          {
            path: `image-${i + 1}.${ext}`,
            name: `图片 ${i + 1}`,
            kind: "image" as const,
            dataUrl: `data:${mime};base64,${data}`,
          },
        ];
      });
      if (text || attachments.length) {
        out.push({
          type: "message_delta",
          sessionId,
          messageId: `replay-user-${at}`,
          role: "user",
          channel: "text",
          delta: text,
          at,
          ...(attachments.length ? { attachments } : {}),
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

    case "text_final":
      out.push({
        type: "text_final",
        sessionId,
        text: String(update.text ?? ""),
        at,
      });
      break;

    case "reasoning_final":
      out.push({
        type: "reasoning_final",
        sessionId,
        text: String(update.text ?? ""),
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
        ...(typeof update.linesAdded === "number"
          ? { linesAdded: update.linesAdded }
          : {}),
        ...(typeof update.linesRemoved === "number"
          ? { linesRemoved: update.linesRemoved }
          : {}),
      });
      break;

    case "approval_request":
      break; // handled by the dedicated server request, which carries an id

    case "approval_timeout": {
      // Fallback translation (the adapter intercepts these with its
      // reverse map before mapUpdate; this covers direct mapping):
      // server ids never equal card ids, callId always converts.
      const callId = String(update.callId ?? "");
      out.push({
        type: "approval_resolved",
        sessionId,
        approvalId: callId
          ? `ap-${sessionId}-${callId}`
          : String(update.approvalId ?? ""),
        decision: "decline",
        at,
      });
      break;
    }

    case "turn_end":
      // Per-iteration end inside a continuing run — NOT the run's end.
      // Mapping this to idle killed the run clock + LiveActivity
      // mid-run (the blank gap above the composer while the sidebar
      // still showed 运行中). Only agent_end idles the session.
      break;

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
        fatal: true,
        at,
      });
      break;

    case "notice": {
      const message = String(update.message ?? "");
      if (message) {
        out.push({
          type: "notice",
          sessionId,
          level: update.level === "warn" ? "warn" : "info",
          message,
          at,
        });
      }
      break;
    }

    case "retry": {
      // Adapter backoff (network drop / 429 / 5xx): without this the
      // desktop showed a bare spinner for up to ~30s and the turn then
      // "failed" — indistinguishable from a hang. Surface each retry
      // as a warn notice; the reducer collapses consecutive repeats
      // (Trae runs the schedule once per SOLO function).
      const attempt = Number(update.attempt ?? 0);
      const maxRetries = Number(update.maxRetries ?? 0);
      if (attempt > 0 && maxRetries > 0) {
        const delaySec = Number((Number(update.delayMs ?? 0) / 1000).toFixed(1));
        const status =
          typeof update.status === "number" && update.status > 0
            ? `，HTTP ${update.status}`
            : "";
        out.push({
          type: "notice",
          sessionId,
          level: "warn",
          message: `请求失败，正在自动重试 ${attempt}/${maxRetries}（${delaySec}s 后重试${status}）`,
          at,
        });
      }
      break;
    }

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

/** Convert harness diff-service output into the UI model. Counts come
 *  from the same parser the diff body renders with (parseUnifiedDiff):
 *  a naive startsWith("+")/"-" count disagrees with the body whenever
 *  a deleted line's content starts with "--" (raw "--- ..."), which
 *  showed −1 in the header over 2 deleted body rows. */
export function mapDiff(raw: unknown): DiffFile[] {
  const files = (raw as { files?: unknown })?.files;
  if (!Array.isArray(files)) return [];
  return files.map((f) => {
    const o = f as { path?: string; status?: string; patch?: string };
    const patch = String(o.patch ?? "");
    const parsed = parseUnifiedDiff(patch);
    const additions = parsed.additions;
    const deletions = parsed.deletions;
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
  /** Oldest derived-message index the client currently holds (paging). */
  private historyOldest: number | null = null;

  /** While loading an older page, mapped events collect here instead
   *  of emitting (they prepend as one batch when the page lands). */
  private prependCollect: {
    sessionId: string;
    events: HarnessEvent[];
    ids: MessageAssembler;
  } | null = null;
  private pending = new Map<
    string | number,
    { resolve: (m: RpcMessage) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private nextId = 1;
  private approvalIds = new Map<string, { rpcId: string; sessionId: string }>(); // card id -> rpc id + owner session
  /** Server approval id (approval-<callId>-<uuid>) -> client card id
   *  (ap-<callId>): approval_timeout notifications carry the SERVER id,
   *  so without this reverse map they never match the card node. */
  private approvalServerIds = new Map<string, string>();
  private unlisten: (() => void) | null = null;
  private exitUnlisten: (() => void) | null = null;
  private stderrUnlisten: (() => void) | null = null;
  /** Last server stderr lines, surfaced in handshake failure advice. */
  private stderrTail: string[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private preferredShell?: string;
  private reconnectAttempts = 0;
  private stopped = false;
  /** Live PTY ids created through this adapter (panel tabs). */
  private terminalIds = new Set<string>();
  /** Batched terminal output: flush every 100ms into the external
   *  terminal store instead of per-line dispatches re-rendering the app. */
  private terminalBuffers = new Map<string, string>();
  private terminalFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private queueTerminalOutput(terminalId: string, data: string): void {
    if (!data) return;
    this.terminalBuffers.set(
      terminalId,
      (this.terminalBuffers.get(terminalId) ?? "") + data,
    );
    if (this.terminalFlushTimers.has(terminalId)) return;
    const timer = setTimeout(() => {
      this.terminalFlushTimers.delete(terminalId);
      const buf = this.terminalBuffers.get(terminalId) ?? "";
      this.terminalBuffers.delete(terminalId);
      if (buf) {
        // Outside React state: only the terminal panel re-renders.
        appendTerminalOutput(terminalId, buf);
      }
    }, 100);
    timer.unref?.();
    this.terminalFlushTimers.set(terminalId, timer);
  }
  /** Most recently created PTY id (default restart/input fallback). */
  private lastTerminalId: string | null = null;
  /** PTY tab currently on screen (set by the panel) — bash output
   *  mirrors there, not blindly into the most recently created PTY. */
  private activeTerminalId: string | null = null;

  setActiveTerminal(terminalId: string | null): void {
    this.activeTerminalId = terminalId;
  }

  private mirrorTerminalId(): string | null {
    if (this.activeTerminalId && this.terminalIds.has(this.activeTerminalId)) {
      return this.activeTerminalId;
    }
    // No live PTY: mirror nowhere instead of inventing a synthetic
    // term-1 buffer that no tab ever renders or cleans up.
    return this.lastTerminalId;
  }
  /** In-flight terminal/create, shared so rapid clicks spawn one PTY. */
  private terminalCreatePending: Promise<string | null> | null = null;
  /** Per-session delta assemblers: notifications carry their real
   *  sessionId and background sessions keep streaming while the user
   *  looks at another one — a single shared assembler would rotate
   *  ids across sessions and corrupt both transcripts. */
  private assemblers = new Map<string, MessageAssembler>();
  private lastSeqBySession = new Map<string, number>();
  /** sessionId -> cwd, learned from session_created payloads (diff/list is per-workspace). */
  private sessionCwds = new Map<string, string>();

  private idsFor(sessionId: string): MessageAssembler {
    let a = this.assemblers.get(sessionId);
    if (!a) {
      a = new MessageAssembler();
      this.assemblers.set(sessionId, a);
    }
    return a;
  }

  start(emit: (e: HarnessEvent) => void): void {
    this.emit = emit;
    this.stopped = false;

    const bridge = window.witness;
    if (!bridge) {
      emit({
        type: "error",
        sessionId: "",
        message: "未检测到桌面桥接（window.witness）",
        advice: "本地服务需要在 Electron 桌面端中运行；浏览器预览仅供查看布局。",
        retryable: false,
        transport: true,
        at: Date.now(),
      });
      return;
    }

    this.unlisten = bridge.onMessage((line: string) => this.onLine(line));
    this.exitUnlisten = bridge.onExit(() => this.onServerExit());
    this.stderrUnlisten =
      bridge.onServerStderr?.((line) => {
        this.stderrTail = [...this.stderrTail.slice(-7), line];
      }) ?? null;
    // Seed from the main-process buffer: the server started before this
    // subscription existed, and its first crash lines are the useful ones.
    void bridge
      .getServerStderr?.()
      .then((lines) => {
        if (Array.isArray(lines) && lines.length) {
          this.stderrTail = [...lines.slice(-8)];
        }
      })
      .catch(() => {});
    void this.handshake();
  }

  stop(): void {
    this.stopped = true;
    // Release every server-side PTY so shells do not outlive the client.
    for (const terminalId of this.terminalIds) {
      clearTerminalBuffer(terminalId);
      this.emit?.({ type: "terminal_closed", terminalId });
      window.witness?.send(
        JSON.stringify({
          id: this.nextId++,
          method: "terminal/close",
          params: { terminalId },
        }),
      );
    }
    this.terminalIds.clear();
    this.lastTerminalId = null;
    this.terminalCreatePending = null;
    this.unlisten?.();
    this.unlisten = null;
    this.exitUnlisten?.();
    this.exitUnlisten = null;
    this.stderrUnlisten?.();
    this.stderrUnlisten = null;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    for (const t of this.terminalFlushTimers.values()) clearTimeout(t);
    this.terminalFlushTimers.clear();
    this.terminalBuffers.clear();
    // Settle outstanding requests so callers don't sit on a 15s timeout after
    // a transport swap; treat them as cancelled rather than hanging.
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve({ error: { code: -1, message: "adapter stopped" } });
    }
    this.pending.clear();
    this.approvalIds.clear();
    this.approvalServerIds.clear();
    this.assemblers.clear();
    this.emit = null;
  }

  /* ---------------- AdapterCommands ---------------- */

  sendPrompt(
    text: string,
    attachments: FileAttachment[],
    opts?: { skills?: string[] },
  ): void {
    if (!this.sessionId) return;
    // Optimistic local echo: without it the user's
    // own bubble never renders in real mode — the server's turn_start
    // prompt is not mapped to a user node.
    this.emit?.({
      type: "message_delta",
      sessionId: this.sessionId,
      messageId: `m-user-${Date.now()}`,
      role: "user",
      channel: "text",
      delta: text,
      at: Date.now(),
      ...(attachments.length ? { attachments } : {}),
    });
    // Non-image attachments travel as path references (the model reads
    // them through its file tools). Images travel as server-resolved
    // content blocks: the server reads the bytes and the model adapter
    // either sends them as vision input or substitutes DSH-style
    // "[image omitted …]" text when the model is text-only — sending
    // only a path made models guess at screenshots via OCR scripts.
    const fileAttachments = attachments.filter((a) => a.kind !== "image");
    const imageAttachments = attachments.filter((a) => a.kind === "image");
    const extra = fileAttachments.length
      ? `\n\n附加上下文：${fileAttachments.map((a) => a.path).join(", ")}`
      : "";
    // Model/permission selection lives in the store and is mirrored to
    // localStorage prefs; the transport reads it from there so it stays
    // independent of React state. The server applies both per prompt.
    const prefs = readStoredSelection();
    // Sends while a turn is running always go through session/prompt:
    // the server queues them as follow-up turns (with attachments
    // intact) that execute after the current turn ends. The composer
    // shows them in its waiting queue meanwhile.
    // Capture the target session NOW: attributing a late failure to
    // whatever session is current when the response lands would dump
    // the error into the wrong transcript after a switch.
    const promptSessionId = this.sessionId;
    void this.request("session/prompt", {
      sessionId: promptSessionId,
      text: text + extra,
      ...(imageAttachments.length
        ? {
            attachments: imageAttachments.map((a) => ({
              kind: "image",
              path: a.path,
              name: a.name,
            })),
          }
        : {}),
      ...(prefs.modelId ? { model: prefs.modelId } : {}),
      ...(prefs.providerId ? { provider: prefs.providerId } : {}),
      ...(prefs.permissionId ? { permission: prefs.permissionId } : {}),
      ...(prefs.reasoningId ? { reasoningEffort: prefs.reasoningId } : {}),
      // Always send the mode explicitly: omitting it would leave a
      // previously-selected expert session stuck in expert.
      mode: prefs.modeId ?? "minimal",
      ...(prefs.sandboxMode ? { sandbox: prefs.sandboxMode } : {}),
      ...(opts?.skills?.length ? { skills: opts.skills } : {}),
      ...(prefs.apiKey ? { apiKey: prefs.apiKey } : {}),
      ...(prefs.baseURL ? { baseURL: prefs.baseURL } : {}),
    }).then((m) => {
      // Surface transport failures: the optimistic bubble already
      // rendered, so a dropped request must not fail silently.
      if (m.error && promptSessionId) {
        this.emit?.({
          type: "error",
          sessionId: promptSessionId,
          message: `消息发送失败：${m.error.message}`,
          advice: "本地服务可能未就绪，请稍后重试。",
          retryable: true,
          at: Date.now(),
        });
      }
    });
  }

  cancel(): void {
    if (!this.sessionId) return;
    const cancelSessionId = this.sessionId;
    void this.request("session/cancel", { sessionId: cancelSessionId }).then((m) => {
      if (m.error && cancelSessionId) {
        this.emit?.({
          type: "error",
          sessionId: cancelSessionId,
          message: `停止请求失败：${m.error.message}`,
          retryable: true,
          at: Date.now(),
        });
      }
    });
  }

  decide(approvalId: string, decision: ApprovalDecision): boolean {
    const entry = this.approvalIds.get(approvalId);
    if (!entry) return false;
    const { rpcId, sessionId } = entry;
    this.approvalIds.delete(approvalId);
    this.approvalServerIds.delete(rpcId);
    window.witness?.send(JSON.stringify({ id: rpcId, result: { decision } }));
    // Stamp the OWNING session, not whichever is current now.
    const ownerSessionId = sessionId || this.sessionId;
    if (ownerSessionId) {
      this.emit?.({
        type: "approval_resolved",
        sessionId: ownerSessionId,
        approvalId,
        decision,
        at: Date.now(),
      });
    }
    return true;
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
    this.beginResume(sessionId, previous);
  }

  /**
   * Collect-then-flush replay for `sessionId` (already the adapter's
   * current pointer). On failure with a `revertTo` target: switch the
   * store back via resume_failed and replay that session instead —
   * previously the store stayed on the broken target with an empty
   * transcript and the skeleton stuck forever. Revert happens at most
   * once (the recursive call passes no revert target).
   */
  private beginResume(sessionId: string, revertTo?: string): void {
    this.assemblers.delete(sessionId);
    this.historyOldest = null;
    // Batch the replay: collect mapped events while the server streams
    // the tail page, then fold them in ONE history_prepend dispatch.
    // Emitting per-notification re-rendered the whole transcript for
    // every replayed message — the visible switch-session jank.
    const collect: NonNullable<RealAdapter["prependCollect"]> = {
      sessionId,
      events: [],
      ids: new MessageAssembler(),
    };
    this.prependCollect = collect;
    // Initial tail is 120 (not 300): switching sessions mounts the
    // whole replay at once, and 300 nodes with markdown parsing +
    // image decode was the visible freeze. Older pages paginate in
    // at 300/page via loadOlderHistory.
    void this.request("session/resume", { sessionId, limit: 120 }).then((m) => {
      if (this.prependCollect === collect) this.prependCollect = null;
      if (!m.error && this.sessionId === sessionId) {
        const r = m.result as
          | { total?: unknown; hasMore?: unknown; oldestIndex?: unknown }
          | undefined;
        const total = typeof r?.total === "number" ? r.total : 0;
        const hasMore = r?.hasMore === true;
        const oldestIndex = typeof r?.oldestIndex === "number" ? r.oldestIndex : 0;
        this.historyOldest = oldestIndex;
        if (collect.events.length) {
          this.emit?.({
            type: "history_prepend",
            sessionId,
            events: collect.events,
            total,
            hasMore,
            oldestIndex,
          });
        } else {
          this.emit?.({ type: "history_page", sessionId, total, hasMore, oldestIndex });
        }
      }
      if (m.error && this.sessionId === sessionId) {
        this.emit?.({
          type: "error",
          sessionId,
          message: `恢复会话失败：${m.error.message}`,
          advice: "会话文件可能已损坏或被移动。",
          retryable: true,
          at: Date.now(),
        });
        if (revertTo) {
          this.sessionId = revertTo;
          this.emit?.({
            type: "resume_failed",
            sessionId,
            previousId: revertTo,
            reason: String(m.error.message ?? ""),
            at: Date.now(),
          });
          this.beginResume(revertTo);
        } else {
          this.sessionId = sessionId;
        }
      }
    }).catch(() => {
      if (this.prependCollect === collect) this.prependCollect = null;
    });
  }

  /** Load the next older page of the active session's history by
   *  replaying the slice before the oldest held index; the mapped
   *  events are collected (not emitted live) and prepended as one
   *  batch so the transcript grows upward without layout jumps. */
  async loadOlderHistory(): Promise<boolean> {
    if (!window.witness || !this.sessionId || this.prependCollect) return false;
    const before = this.historyOldest;
    if (before === null || before <= 0) return false;
    const sessionId = this.sessionId;
    const collect: NonNullable<RealAdapter["prependCollect"]> = {
      sessionId,
      events: [],
      ids: new MessageAssembler(),
    };
    this.prependCollect = collect;
    try {
      const m = await this.request(
        "session/resume",
        { sessionId, limit: 300, before },
        30000,
      );
      // Guarded clear (same as beginResume): a resume that started
      // during the await owns prependCollect now — nulling it would
      // tear that collect apart and drop its batching.
      if (this.prependCollect === collect) this.prependCollect = null;
      if (this.sessionId !== sessionId || m.error) return false;
      const r = m.result as
        | { total?: unknown; hasMore?: unknown; oldestIndex?: unknown }
        | undefined;
      const total = typeof r?.total === "number" ? r.total : before;
      const hasMore = r?.hasMore === true;
      const oldestIndex = typeof r?.oldestIndex === "number" ? r.oldestIndex : 0;
      this.historyOldest = oldestIndex;
      if (collect.events.length) {
        this.emit?.({
          type: "history_prepend",
          sessionId,
          events: collect.events,
          total,
          hasMore,
          oldestIndex,
        });
      } else {
        this.emit?.({ type: "history_page", sessionId, total, hasMore, oldestIndex });
      }
      return hasMore;
    } catch {
      if (this.prependCollect === collect) this.prependCollect = null;
      return false;
    }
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

  async readFile(path: string, cwd?: string): Promise<FileReadResult | undefined> {
    if (!window.witness) return undefined;
    const m = await this.request("witness/files/read", {
      path,
      ...(cwd ? { cwd } : {}),
    });
    const file = (m.result as { file?: Record<string, unknown> } | undefined)?.file;
    if (!file || typeof file.absPath !== "string") return undefined;
    const kind =
      file.kind === "pdf" || file.kind === "docx" || file.kind === "image" || file.kind === "binary"
        ? file.kind
        : "text";
    return {
      kind,
      absPath: file.absPath,
      size: Number(file.size ?? 0),
      ...(typeof file.content === "string" ? { content: file.content } : {}),
      ...(file.truncated === true ? { truncated: true } : {}),
    };
  }

  async writeFile(path: string, cwd: string | undefined, content: string): Promise<boolean> {
    if (!window.witness) return false;
    const m = await this.request("witness/files/write", {
      path,
      content,
      ...(cwd ? { cwd } : {}),
    });
    return (m.result as { ok?: unknown } | undefined)?.ok === true;
  }

  archiveSession(sessionId: string, archived: boolean): void {
    void this.request("witness/sessions/archive", { sessionId, archived }).then((m) => {
      if (m.error) {
        this.emit?.({
          type: "error",
          sessionId,
          message: `${archived ? "归档" : "取消归档"}会话失败：${m.error.message}`,
          retryable: true,
          at: Date.now(),
        });
      }
    });
  }

  renameSession(sessionId: string, title: string): void {
    void this.request("witness/sessions/rename", { sessionId, title }).then((m) => {
      if (m.error) {
        this.emit?.({
          type: "error",
          sessionId,
          message: `重命名会话失败：${m.error.message}`,
          retryable: true,
          at: Date.now(),
        });
      }
    });
  }

  async forkSession(sessionId: string): Promise<string | null> {
    const m = await this.request("witness/sessions/fork", { sessionId });
    const result = m.result as { ok?: unknown; sessionId?: unknown; title?: unknown } | undefined;
    if (result?.ok !== true || typeof result.sessionId !== "string" || !result.sessionId) {
      return null;
    }
    // Pull the fork (and any title changes) into the sidebar list.
    await this.emitListedSessions();
    return result.sessionId;
  }

  /** Re-emit session_created for every listed session (post-fork refresh). */
  async emitListedSessions(): Promise<void> {
    const emit = this.emit;
    if (!emit) return;
    const listed = await this.request("session/list", {}, 8000);
    const listedSessions = (
      listed.result as { sessions?: unknown[] } | undefined
    )?.sessions;
    if (!Array.isArray(listedSessions)) return;
    for (const raw of listedSessions) {
      const s = raw as Record<string, unknown>;
      const id = String(s.id ?? s.sessionId ?? "");
      if (!id) continue;
      const updated =
        typeof s.updatedAt === "string" ? Date.parse(s.updatedAt) : NaN;
      const cwd = String(s.cwd ?? "");
      if (cwd) this.sessionCwds.set(id, cwd);
      emit({
        type: "session_created",
        sessionId: id,
        title:
          String(s.title || s.firstPrompt || "未命名会话").trim().slice(0, 60) ||
          "未命名会话",
        project: basename(cwd) || "workspace",
        cwd,
        model: String(s.model ?? "unknown"),
        archived: s.archived === true,
        tokensIn: typeof s.tokensIn === "number" ? s.tokensIn : undefined,
        tokensOut: typeof s.tokensOut === "number" ? s.tokensOut : undefined,
        tokensCached:
          typeof s.tokensCached === "number" ? s.tokensCached : undefined,
        file: typeof s.file === "string" && s.file ? s.file : undefined,
        at: Number.isFinite(updated) ? updated : Date.now(),
      });
    }
    // Listing complete: pin persistence may now write safely.
    emit({ type: "sessions_listed" });
  }

  async listPlugins(): Promise<PluginSummary[]> {
    if (!window.witness) return [];
    // Discovery runs network fetches server-side; give it room beyond
    // the 15s default so a slow gateway doesn't read as "no plugins".
    const m = await this.request("witness/plugins/list", {}, 45000);
    const plugins = (m.result as { plugins?: unknown } | undefined)?.plugins;
    if (!Array.isArray(plugins)) return [];
    return plugins.flatMap((raw) => {
      const o = raw as Record<string, unknown>;
      const name = String(o.name ?? "");
      if (!name) return [];
      const rawProvider = o.provider as Record<string, unknown> | undefined;
      const provider =
        rawProvider && typeof rawProvider.id === "string" && typeof rawProvider.baseURL === "string"
          ? {
              id: String(rawProvider.id),
              label: String(rawProvider.label ?? rawProvider.id),
              baseURL: String(rawProvider.baseURL),
              defaultModel: String(rawProvider.defaultModel ?? ""),
              keyEnv: String(rawProvider.keyEnv ?? ""),
              keyHint: String(rawProvider.keyHint ?? "sk-..."),
              keyUrl: String(rawProvider.keyUrl ?? ""),
              models: Array.isArray(rawProvider.models)
                ? rawProvider.models.flatMap((m) => {
                    const mm = m as Record<string, unknown>;
                    const mid = String(mm.id ?? "");
                    return mid
                      ? [
                          {
                            id: mid,
                            label: String(mm.label ?? mid),
                            hint: String(mm.hint ?? ""),
                            ...(typeof mm.supportsImages === "boolean"
                              ? { supportsImages: mm.supportsImages }
                              : {}),
                          },
                        ]
                      : [];
                  })
                : [],
              authAvailable: rawProvider.authAvailable === true,
              ...(rawProvider.auth && typeof rawProvider.auth === "object"
                ? {
                    auth: {
                      file: String((rawProvider.auth as Record<string, unknown>).file ?? ""),
                      format:
                        (rawProvider.auth as Record<string, unknown>).format === "json"
                          ? ("json" as const)
                          : ("raw" as const),
                    },
                  }
                : {}),
            }
          : undefined;
      return [
        {
          name,
          version: String(o.version ?? ""),
          description: String(o.description ?? ""),
          path: String(o.path ?? ""),
          source:
            o.source === "user"
              ? ("user" as const)
              : o.source === "bundled"
                ? ("bundled" as const)
                : ("workspace" as const),
          ...(provider ? { provider } : {}),
          ...(typeof (o.skill as Record<string, unknown> | undefined)?.dir === "string"
            ? { skill: { dir: String((o.skill as Record<string, unknown>).dir) } }
            : {}),
          enabled: o.enabled !== false,
        },
      ];
    });
  }

  async listSkills(): Promise<SkillSummary[]> {
    if (!window.witness) return [];
    const m = await this.request("witness/skills/list", {});
    const skills = (m.result as { skills?: unknown } | undefined)?.skills;
    if (!Array.isArray(skills)) return [];
    return skills.flatMap((raw) => {
      const o = raw as Record<string, unknown>;
      const name = String(o.name ?? "");
      if (!name) return [];
      return [
        {
          name,
          description: String(o.description ?? ""),
          dir: String(o.dir ?? ""),
          enabled: o.enabled !== false,
        },
      ];
    });
  }

  async setPluginEnabled(name: string, enabled: boolean): Promise<boolean> {
    if (!window.witness) return false;
    const m = await this.request("witness/plugins/set-enabled", { name, enabled });
    return (m.result as { ok?: unknown } | undefined)?.ok === true;
  }

  async listMcpServers(probe: boolean, onlyName?: string): Promise<McpListResult> {
    if (!window.witness) return { servers: [] };
    const m = await this.request("witness/mcp/list", {
      probe,
      ...(onlyName ? { onlyName } : {}),
    });
    const result = m.result as { servers?: unknown; configError?: unknown } | undefined;
    const rawServers = Array.isArray(result?.servers) ? result.servers : [];
    const servers: McpServerSummary[] = rawServers.flatMap((raw) => {
      const o = raw as Record<string, unknown>;
      const name = String(o.name ?? "");
      if (!name) return [];
      return [
        {
          name,
          command: String(o.command ?? ""),
          ...(typeof o.url === "string" && o.url ? { url: o.url } : {}),
          args: Array.isArray(o.args)
            ? o.args.filter((a): a is string => typeof a === "string")
            : [],
          envKeys: Array.isArray(o.envKeys)
            ? o.envKeys.filter((a): a is string => typeof a === "string")
            : [],
          connected: typeof o.connected === "boolean" ? o.connected : null,
          toolCount: Number(o.toolCount ?? 0),
          source:
            o.source === "user" ||
            o.source === "workbuddy" ||
            o.source === "codebuddy" ||
            o.source === "bundled"
              ? o.source
              : ("workspace" as const),
          ...(typeof o.error === "string" && o.error ? { error: o.error } : {}),
        },
      ];
    });
    return {
      servers,
      ...(typeof result?.configError === "string" && result.configError
        ? { configError: result.configError }
        : {}),
    };
  }

  async addMcpServer(server: {
    name: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
  }): Promise<boolean> {
    if (!window.witness) return false;
    const m = await this.request("witness/mcp/add", { server });
    return (m.result as { ok?: unknown } | undefined)?.ok === true;
  }

  async removeMcpServer(name: string): Promise<boolean> {
    if (!window.witness) return false;
    const m = await this.request("witness/mcp/remove", { name });
    return (m.result as { ok?: unknown } | undefined)?.ok === true;
  }

  async trustMcpWorkspace(cwd?: string): Promise<boolean> {
    if (!window.witness) return false;
    const m = await this.request("witness/mcp/trust-workspace", cwd ? { cwd } : {});
    return (m.result as { ok?: unknown } | undefined)?.ok === true;
  }

  async listFiles(cwd?: string): Promise<string[]> {
    if (!window.witness) return [];
    const m = await this.request("witness/files/list", cwd ? { cwd } : {});
    const files = (m.result as { files?: unknown } | undefined)?.files;
    return Array.isArray(files) ? files.filter((f): f is string => typeof f === "string") : [];
  }

  async getGitBranch(cwd?: string): Promise<string | null> {
    if (!window.witness) return null;
    const m = await this.request("witness/git/branch", cwd ? { cwd } : {});
    const branch = (m.result as { branch?: unknown } | undefined)?.branch;
    return typeof branch === "string" && branch ? branch : null;
  }

  async searchSessions(query: string): Promise<SessionSearchHit[]> {
    if (!window.witness) return [];
    const m = await this.request("witness/sessions/search", { query });
    const sessions = (m.result as { sessions?: unknown } | undefined)?.sessions;
    if (!Array.isArray(sessions)) return [];
    return sessions.flatMap((raw) => {
      const s = raw as Record<string, unknown>;
      const sessionId = String(s.id ?? s.sessionId ?? "");
      if (!sessionId) return [];
      const updated =
        typeof s.updatedAt === "string" ? Date.parse(s.updatedAt) : NaN;
      return [
        {
          sessionId,
          title: String(s.title || s.firstPrompt || "未命名会话").trim().slice(0, 60),
          cwd: String(s.cwd ?? ""),
          model: String(s.model ?? "unknown"),
          snippet: String(s.snippet ?? ""),
          at: Number.isFinite(updated) ? updated : Date.now(),
        },
      ];
    });
  }

  /** Start a fresh session (optionally in another workspace directory).
   *  New sessions open on the LAST-USED selection (sel.modelId), which
   *  persists across restarts; the settings default only matters at
   *  bootstrap, when marking a model default also selects it now. */
  newSession(cwd?: string): void {
    // Boundary guard: only a real string path may enter the RPC
    // params — anything else (a stray DOM/React event object from a
    // mis-wired onClick) would explode JSON.stringify downstream
    // and take the whole window to the error boundary.
    cwd = typeof cwd === "string" && cwd.trim() ? cwd : undefined;
    const sel = readStoredSelection();
    void this.request(
      "session/new",
      {
        ...(cwd ? { cwd } : {}),
        ...(sel.modelId ? { model: sel.modelId } : {}),
        ...(sel.providerId ? { provider: sel.providerId } : {}),
        ...(sel.apiKey ? { apiKey: sel.apiKey } : {}),
        ...(sel.baseURL ? { baseURL: sel.baseURL } : {}),
        ...(sel.reasoningId ? { reasoningEffort: sel.reasoningId } : {}),
        ...(sel.sandboxMode ? { sandbox: sel.sandboxMode } : {}),
        mode: sel.modeId ?? "minimal",
      },
      8000,
    ).then((m) => {
      const result = m.result as
        | { sessionId?: string; cwd?: string; model?: string }
        | undefined;
      if (!result?.sessionId) {
        this.emit?.({
          type: "error",
          sessionId: "",
          message: `新建会话失败：${m.error?.message ?? "未返回 sessionId"}`,
          retryable: true,
          at: Date.now(),
        });
        return;
      }
      this.sessionId = result.sessionId;
      this.historyOldest = 0;
      this.assemblers.delete(result.sessionId);
      if (result.cwd ?? cwd) this.sessionCwds.set(result.sessionId, result.cwd ?? cwd ?? "");
      this.emit?.({
        type: "session_created",
        sessionId: result.sessionId,
        title: basename(result.cwd ?? cwd ?? "") || "新会话",
        project: basename(result.cwd ?? cwd ?? "") || "workspace",
        cwd: result.cwd ?? cwd ?? "",
        model: result.model ?? sel.modelId ?? "unknown",
        at: Date.now(),
        activate: true,
        empty: true,
      });
      this.refreshDiff();
    });
  }

  refreshDiff(): void {
    if (!this.sessionId) return;
    const cwd = this.sessionCwds.get(this.sessionId);
    void this.request("witness/diff/list", cwd ? { cwd } : {}).then((m) => {
      if (!this.sessionId) return;
      this.emit?.({
        type: "diff_updated",
        sessionId: this.sessionId,
        files: mapDiff(m.result),
        at: Date.now(),
      });
    });
  }

  /** Resolve the addressed PTY, falling back to the most recent one. */
  private resolveTerminalId(terminalId?: string): string | null {
    if (terminalId && this.terminalIds.has(terminalId)) return terminalId;
    return this.lastTerminalId && this.terminalIds.has(this.lastTerminalId)
      ? this.lastTerminalId
      : null;
  }

  terminalInput(terminalId: string, data: string): void {
    const target = this.resolveTerminalId(terminalId);
    if (!target) {
      void this.ensureTerminal();
      return;
    }
    void this.request("terminal/input", { terminalId: target, data });
  }

  terminalResize(terminalId: string, cols: number, rows: number): void {
    const target = this.resolveTerminalId(terminalId);
    if (!target) return;
    void this.request("terminal/resize", { terminalId: target, cols, rows });
  }

  async listApprovalRules(): Promise<ApprovalRule[]> {
    if (!window.witness) return [];
    const m = await this.request("witness/approvals/list", {});
    const rules = (m.result as { rules?: unknown } | undefined)?.rules;
    if (!Array.isArray(rules)) return [];
    return rules.flatMap((raw) => {
      const r = raw as Record<string, unknown>;
      const key = typeof r.key === "string" ? r.key : "";
      if (!key) return [];
      return [
        {
          key,
          name: String(r.name ?? ""),
          family: String(r.family ?? ""),
          addedAt: String(r.addedAt ?? ""),
        },
      ];
    });
  }

  async revokeApprovalRule(key: string): Promise<boolean> {
    if (!window.witness) return false;
    const m = await this.request("witness/approvals/revoke", { key });
    return (m.result as { ok?: unknown } | undefined)?.ok === true;
  }

  /** Restart one PTY (default: most recent) with a chosen shell. */
  restartTerminal(shell?: string, terminalId?: string): void {
    this.preferredShell = shell || undefined;
    const target = this.resolveTerminalId(terminalId);
    if (target) this.closeTerminal(target);
    void (async () => {
      // A create already in flight would swallow this restart (and
      // its shell choice): let it settle first, then really create.
      if (this.terminalCreatePending) {
        try {
          await this.terminalCreatePending;
        } catch {
          /* creation failed — fall through and retry creation */
        }
      }
      await this.createTerminal(shell);
    })();
  }

  /** Close one PTY tab locally and on the server (idempotent). */
  closeTerminal(terminalId: string): void {
    if (!this.terminalIds.has(terminalId)) return;
    this.terminalIds.delete(terminalId);
    clearTerminalBuffer(terminalId);
    if (this.lastTerminalId === terminalId) {
      this.lastTerminalId = [...this.terminalIds].at(-1) ?? null;
    }
    this.emit?.({ type: "terminal_closed", terminalId });
    void this.request("terminal/close", { terminalId });
  }

  /**
   * Always spawn a new server-side PTY and announce it (reducer makes it
   * the active tab). Concurrent calls share one in-flight creation.
   */
  createTerminal(shell?: string): Promise<string | null> {
    if (this.terminalCreatePending) return this.terminalCreatePending;
    const run = (async (): Promise<string | null> => {
      const effectiveShell = shell ?? this.preferredShell;
      const m = await this.request("terminal/create", {
        cols: 80,
        rows: 24,
        ...(effectiveShell ? { shell: effectiveShell } : {}),
      });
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
        return null;
      }
      this.terminalIds.add(result.terminalId);
      this.lastTerminalId = result.terminalId;
      this.emit?.({
        type: "terminal_created",
        terminalId: result.terminalId,
        at: Date.now(),
      });
      return result.terminalId;
    })();
    this.terminalCreatePending = run;
    void run.finally(() => {
      if (this.terminalCreatePending === run) this.terminalCreatePending = null;
    });
    return run;
  }

  /** Create the first PTY when none exists (panel mount); else no-op. */
  ensureTerminal(): Promise<string | null> {
    if (this.terminalIds.size > 0) {
      return Promise.resolve(this.lastTerminalId ?? [...this.terminalIds][0] ?? null);
    }
    return this.createTerminal();
  }

  /* ---------------- internals ---------------- */

  /** Server process exited mid-session: settle pending calls and re-handshake with backoff. */
  private onServerExit(): void {
    if (this.stopped) return;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve({ error: { code: -1, message: "server exited" } });
    }
    this.pending.clear();
    // Dead server: every pending approval/assembler is orphaned.
    this.approvalIds.clear();
    this.approvalServerIds.clear();
    this.assemblers.clear();
    this.sessionId = null;
    // Dead transport: tabs must not linger as zombies — clear their
    // buffers and close them out before reconnect re-handshakes.
    for (const terminalId of this.terminalIds) {
      clearTerminalBuffer(terminalId);
      this.emit?.({ type: "terminal_closed", terminalId });
    }
    this.terminalIds.clear();
    this.lastTerminalId = null;
    this.terminalCreatePending = null;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    if (this.reconnectAttempts >= 5) {
      const tail = this.stderrTail.slice(-3).join(" ").slice(0, 240);
      this.emit?.({
        type: "error",
        sessionId: "",
        message: "多次重连失败",
        advice: tail
          ? `服务端记录：${tail}`
          : "检查 `witness --server` 进程是否仍在运行。",
        retryable: true,
        transport: true,
        at: Date.now(),
      });
      return;
    }
    const delay = 250 * Math.pow(2, this.reconnectAttempts++);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) void this.handshake();
    }, delay);
  }

  private handshakeInFlight = false;

  private async handshake(): Promise<void> {
    if (this.handshakeInFlight) return;
    this.handshakeInFlight = true;
    try {
      await this.handshakeOnce();
    } finally {
      this.handshakeInFlight = false;
    }
  }

  private async handshakeOnce(): Promise<void> {
    const emit = this.emit;
    if (!emit) return;
    emit({ type: "status_change", sessionId: "", status: "idle", at: Date.now() });

    const init = await this.request("initialize", {}, 8000);
    if (init.error) {
      this.failHandshake(init.error.message);
      return;
    }

    // Create the fresh session FIRST so the UI becomes interactive
    // immediately; the persisted-list scan (~0.5s over ~200 session
    // files) then fills the sidebar in the background. Listing first
    // put the whole scan on the critical path of every cold start.
    const created = await this.request("session/new", {}, 8000);
    const result = created.result as
      | { sessionId?: string; cwd?: string; model?: string }
      | undefined;
    if (!result?.sessionId) {
      this.failHandshake("session/new 未返回 sessionId");
      return;
    }

    this.sessionId = result.sessionId;
    if (result.cwd) this.sessionCwds.set(result.sessionId, result.cwd);
    this.reconnectAttempts = 0;

    emit({
      type: "session_created",
      sessionId: result.sessionId,
      title: basename(result.cwd ?? "") || "新会话",
      project: basename(result.cwd ?? "") || "workspace",
      cwd: result.cwd ?? "",
      model: result.model ?? "unknown",
      at: Date.now(),
      activate: true,
    });

    void this.emitListedSessions();
    this.refreshDiff();
  }

  private failHandshake(message: string): void {
    const tail = this.stderrTail.slice(-3).join(" ").slice(0, 240);
    this.emit?.({
      type: "error",
      sessionId: "",
      message: `本地服务连接失败（${message}）`,
      advice: tail
        ? `服务端报错：${tail}。修复后点重新连接重试。`
        : "服务端无响应。稍后点重新连接重试。",
      retryable: true,
      transport: true,
      at: Date.now(),
    });

    // Bounded backoff reconnect: 250 → 500 → 1000 → 2000 → 4000ms.
    if (this.stopped) return;
    if (this.reconnectAttempts >= 5) {
      const tail = this.stderrTail.slice(-3).join(" ").slice(0, 240);
      this.emit?.({
        type: "error",
        sessionId: "",
        message: "多次重连失败",
        advice: tail
          ? `服务端记录：${tail}`
          : "检查 `witness --server` 进程是否仍在运行。",
        retryable: true,
        transport: true,
        at: Date.now(),
      });
      return;
    }
    // Single tracked reconnect path (scheduleReconnect guards against
    // duplicate timers scheduling concurrent handshakes).
    this.scheduleReconnect();
  }

  private request(method: string, params: unknown, timeoutMs = 15000): Promise<RpcMessage> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      // Timer is cleared on response (below) — previously every RPC
      // left a live 15s timer behind, which stacked up under
      // per-keystroke terminal traffic.
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) resolve({ error: { code: -1, message: "timeout" } });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        window.witness?.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        // Unserializable params (e.g. a DOM event mistaken for a
        // path) must resolve as a request error, never reject —
        // most callers attach only .then, and an unhandled rejection
        // here reached the render error boundary.
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({
          error: {
            code: -2,
            message: `请求参数不可序列化：${err instanceof Error ? err.message : String(err)}`,
          },
        });
      }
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
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
      return;
    }

    const emit = this.emit;
    if (!emit) return;

    // Server-level error notification (e.g. prompt threw outside a
    // turn): previously dropped on the floor, so the failure was
    // invisible in the UI.
    if (msg.method === "error") {
      const params = msg.params ?? {};
      emit({
        type: "error",
        sessionId: String(params.sessionId ?? ""),
        message: String(params.message ?? "服务端错误"),
        retryable: true,
        fatal: true,
        at: Date.now(),
      });
      return;
    }

    if (msg.method === "session/update") {
      const params = msg.params ?? {};
      const update = (params.update ?? {}) as Record<string, unknown>;
      // Seq-gap diagnostic: server notifications carry a monotonic
      // per-session seq. A gap here proves loss between server emit
      // and this handler (the step-final text reconciliation covers
      // the visible damage either way).
      if (typeof params.seq === "number" && typeof params.sessionId === "string") {
        const prev = this.lastSeqBySession.get(params.sessionId);
        if (prev !== undefined && params.seq !== prev + 1) {
          console.warn(
            `[witness] session/update seq gap for ${params.sessionId}: expected ${prev + 1}, got ${params.seq}`,
          );
        }
        this.lastSeqBySession.set(params.sessionId, params.seq);
      }
      // Route by the sessionId the SERVER stamped on this notification,
      // never by the client's current pointer: background sessions keep
      // streaming while the user views another one, and stamping their
      // events with the current id poured one session's output into
      // another's transcript (the reducer's isActive guards only work
      // when ids are honest).
      const realId =
        typeof params.sessionId === "string" && params.sessionId
          ? params.sessionId
          : this.sessionId;
      if (!realId) return;

      if (update.type === "approval_timeout") {
        // Translate the SERVER approval id to the card id via the
        // reverse map (reject-all path carries no callId), purge the
        // pending-decision entries so a late click can't answer a
        // dead request, and resolve the card locally.
        const serverId = String(update.approvalId ?? "");
        const callId = String(update.callId ?? "");
        const approvalId =
          this.approvalServerIds.get(serverId) ??
          (callId ? `ap-${callId}` : "");
        this.approvalServerIds.delete(serverId);
        if (approvalId) {
          this.approvalIds.delete(approvalId);
          emit({
            type: "approval_resolved",
            sessionId: realId,
            approvalId,
            decision: "decline",
            at: Date.now(),
          });
        }
        return;
      }
      const collect = this.prependCollect;
      const ids =
        collect && collect.sessionId === realId
          ? collect.ids
          : this.idsFor(realId);
      for (const e of mapUpdate(realId, update, Date.now(), ids)) {
        if (collect) {
          if (realId === collect.sessionId) {
            // Replay batch: transcript-shaping events collect for the
            // single prepend; everything else (status/usage/todos/
            // diff/title) applies live to summaries right away —
            // dropping it lost updates for the whole resume window.
            // Approval events stay dropped: the replay itself
            // re-materializes historical cards, and a live card
            // mid-collect would duplicate against the batch.
            if (
              e.type === "message_delta" ||
              e.type === "tool_call_start" ||
              e.type === "tool_call_end" ||
              e.type === "files_created"
            ) {
              collect.events.push(e);
            } else if (e.type !== "approval_request" && e.type !== "approval_resolved") {
              emit(e);
            }
          } else {
            // Another session's live event during our replay: let it
            // land on its summary (status/tokens/title); transcript
            // events for it are dropped by the reducer's isActive
            // guard and materialize on its next resume replay.
            emit(e);
          }
        } else {
          emit(e);
        }
      }
      if (collect) return;

      // Mirror bash tool output into the terminal buffer (current
      // session only — background sessions have no visible terminal).
      if (
        realId === this.sessionId &&
        update.type === "tool_start" &&
        update.name === "bash"
      ) {
        const args = String(update.args ?? "");
        const command = extractCommand(args);
        const mirrorId = this.mirrorTerminalId();
        if (mirrorId) {
          this.queueTerminalOutput(
            mirrorId,
            `\x1b[38;5;245m$ ${command}\x1b[0m\r\n`,
          );
        }
      }
      if (realId === this.sessionId && update.type === "tool_end") {
        const summary = String(update.summary ?? "");
        if (summary) {
          const mirrorId = this.mirrorTerminalId();
          if (mirrorId) {
            this.queueTerminalOutput(mirrorId, `${summary}\r\n`);
          }
        }
      }
      return;
    }

    if (msg.method === "session/request_permission") {
      const params = msg.params ?? {};
      const callId = String(params.callId ?? "");
      const ownerId =
        typeof params.sessionId === "string" && params.sessionId
          ? params.sessionId
          : (this.sessionId ?? "");
      // Session-scoped card id: provider callIds repeat across
      // sessions (call_0…), and background approvals must not
      // overwrite the current session's pending entry.
      const approvalId = ownerId ? `ap-${ownerId}-${callId}` : `ap-${callId}`;
      this.approvalIds.set(approvalId, { rpcId: String(msg.id), sessionId: ownerId });
      this.approvalServerIds.set(String(msg.id), approvalId);
      const reason = String(params.reason ?? "");
      emit({
        type: "approval_request",
        sessionId: ownerId,
        approvalId,
        callId,
        toolName: String(params.name ?? "tool"),
        reason,
        danger: /rm |rmdir|del |git reset|git clean|drop |truncate/i.test(reason),
        turnId: typeof params.turnId === "string" ? params.turnId : undefined,
        at: Date.now(),
      });
      return;
    }

    if (msg.method === "witness/browser/control") {
      // Model-driven browser control: bump the seq counter (App opens
      // the panel only if the user enabled auto-open), forward the op
      // to the embedded view in main, and answer the server request.
      const params = msg.params ?? {};
      const op = String(params.op ?? "state");
      const args =
        params.args && typeof params.args === "object"
          ? (params.args as Record<string, unknown>)
          : {};
      // Only the session being viewed may pop the panel (auto-open
      // setting); background sessions browse silently either way.
      const ownerId =
        typeof params.sessionId === "string" ? params.sessionId : "";
      if (!ownerId || ownerId === this.sessionId) {
        emit({ type: "browser_open_requested" });
      }
      void (async () => {
        try {
          // Register the owning session's workspace as an allowed
          // file: root before forwarding — main enforces the fence
          // at load time (defense in depth behind the server gate).
          const rootCwd =
            (ownerId ? this.sessionCwds.get(ownerId) : undefined) ??
            (this.sessionId ? this.sessionCwds.get(this.sessionId) : undefined);
          if (rootCwd) window.witness?.browserSetFileRoots?.([rootCwd]);
          const result = await window.witness?.browserControl?.(op, args);
          window.witness?.send(
            JSON.stringify({
              id: msg.id,
              result: result ?? { error: "内置浏览器不可用（非桌面端）" },
            }),
          );
        } catch (err) {
          window.witness?.send(
            JSON.stringify({
              id: msg.id,
              error: {
                code: -32000,
                message: err instanceof Error ? err.message : String(err),
              },
            }),
          );
        }
      })();
      return;
    }

    if (msg.method === "terminal/output") {
      const params = msg.params ?? {};
      this.queueTerminalOutput(
        String(params.terminalId ?? this.lastTerminalId ?? "term-1"),
        String(params.data ?? ""),
      );
      return;
    }

    if (msg.method === "terminal/exit") {
      const params = msg.params ?? {};
      const termId = String(params.terminalId ?? this.lastTerminalId ?? "term-1");
      appendTerminalOutput(
        termId,
        `\r\n\x1b[38;5;245m[进程退出，code=${String(params.code ?? 0)}]\x1b[0m\r\n`,
      );
      this.terminalIds.delete(termId);
      if (this.lastTerminalId === termId) {
        this.lastTerminalId = this.terminalIds.values().next().value ?? null;
      }
      emit({ type: "terminal_closed", terminalId: termId });
      // Keep the buffer briefly for the panel's flush of the exit
      // line (clearing synchronously raced it and lost "[进程退出]"),
      // then reclaim it — terminal ids are never reused, so a
      // delayed clear cannot wipe a live terminal's output.
      setTimeout(() => {
        if (!this.terminalIds.has(termId)) clearTerminalBuffer(termId);
      }, 2000);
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
  modeId?: string;
  defaultModelId?: string;
  defaultProviderId?: string;
  baseURL?: string;
  apiKey?: string;
  sandboxMode?: "workspace" | "trusted" | "off";
} {
  try {
    const raw = JSON.parse(localStorage.getItem("witness:prefs") ?? "{}") as {
      modelId?: unknown;
      providerId?: unknown;
      permissionId?: unknown;
      reasoningId?: unknown;
      modeId?: unknown;
      defaultModelId?: unknown;
      defaultProviderId?: unknown;
      providerBaseURL?: unknown;
      providerBaseURLOwner?: unknown;
      sandboxMode?: unknown;
    };
    const providerId = typeof raw.providerId === "string" ? raw.providerId : undefined;
    const rawModelId = typeof raw.modelId === "string" ? raw.modelId : undefined;
    // Shared self-heal (see effectiveSelection): roster check accepts
    // raw or normalized ids, so WorkBuddy's verbatim
    // "deepseek-v4.1-flash" is never misread as a mismatch.
    const eff = effectiveSelection(rawModelId, providerId);
    const effProviderId = eff.providerId;
    const effModelId = eff.modelId;
    return {
      modelId: effModelId,
      providerId: effProviderId,
      permissionId: typeof raw.permissionId === "string" ? raw.permissionId : undefined,
      reasoningId: typeof raw.reasoningId === "string" ? raw.reasoningId : undefined,
      modeId: raw.modeId === "expert" ? "expert" : undefined,
      defaultModelId:
        typeof raw.defaultModelId === "string" && raw.defaultModelId
          ? raw.defaultModelId
          : undefined,
      defaultProviderId:
        typeof raw.defaultProviderId === "string" && raw.defaultProviderId
          ? raw.defaultProviderId
          : undefined,
      // A saved custom endpoint only ever applies to the provider it
      // was saved under. Sending it across a provider switch routed a
      // DeepSeek selection to the Trae gateway (hostname-based adapter
      // routing on the server). Legacy saves have no owner → dropped.
      baseURL:
        typeof raw.providerBaseURL === "string" &&
        raw.providerBaseURL &&
        raw.providerBaseURLOwner === effProviderId
          ? raw.providerBaseURL
          : // Plugin providers have no builtin server preset: fall back to
            // the endpoint declared in their plugin manifest.
            (effProviderId
              ? readCachedPluginProviders().find((p) => p.id === effProviderId)?.baseURL
              : undefined),
      sandboxMode:
        raw.sandboxMode === "workspace" ||
        raw.sandboxMode === "trusted" ||
        raw.sandboxMode === "off"
          ? raw.sandboxMode
          : raw.permissionId === "full"
            ? "off"
            : "trusted",
      // Through getApiKey so encrypted-at-rest values are decrypted.
      apiKey: effProviderId ? getApiKey(effProviderId) || undefined : undefined,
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
