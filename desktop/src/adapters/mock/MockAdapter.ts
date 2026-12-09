import type { ApprovalDecision, FileAttachment, HarnessEvent } from "../../types/harness";
import type { HarnessAdapter } from "../types";
import { AFTER_APPROVAL, FAILURE_SCRIPT, FIXTURE, SEED_SESSIONS, SEED_STATUSES } from "./fixture";

/** Demo file list for @-mention search (the real adapter queries the server). */
const MOCK_FILES = [
  "src/App.tsx",
  "src/main.tsx",
  "src/state/reducer.ts",
  "src/state/store.tsx",
  "src/components/composer/Composer.tsx",
  "src/components/conversation/Conversation.tsx",
  "src/adapters/real/RealAdapter.ts",
  "src/types/harness.ts",
  "src/lib/diff.ts",
  "package.json",
  "vite.config.ts",
];

/**
 * Replays a scripted event stream. Used for visual acceptance without a backend.
 *
 * It behaves like a real adapter: same event shapes, same ordering guarantees,
 * cancellable, and it reacts to approvals instead of auto-confirming.
 */
export class MockAdapter implements HarnessAdapter {
  readonly kind = "mock" as const;

  private emit: ((e: HarnessEvent) => void) | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private cursor = 0;
  private stopped = false;
  private terminalAnnounced = false;

  start(emit: (e: HarnessEvent) => void): void {
    this.emit = emit;
    this.stopped = false;
    this.cursor = 0;

    // The primary session must be created FIRST so it becomes the active one;
    // historical sessions are seeded after it (they only populate the sidebar).
    const [headDelay, headEvent] = FIXTURE[0];
    emit(headEvent);
    for (const e of SEED_SESSIONS) emit(e);
    for (const e of SEED_STATUSES) emit(e);

    this.ensureTerminal();
    this.schedule(FIXTURE.slice(1), headDelay);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.emit = null;
  }

  /* ---------------- AdapterCommands ---------------- */

  sendPrompt(text: string, attachments: FileAttachment[]): void {
    const emit = this.emit;
    if (!emit) return;
    emit({
      type: "message_delta",
      sessionId: this.fixtureSessionId(),
      messageId: `m-user-${Date.now()}`,
      role: "user",
      channel: "text",
      delta: attachments.length
        ? `${text}\n\n(附带 ${attachments.map((a) => a.name).join(", ")})`
        : text,
      at: Date.now(),
    });
    emit({
      type: "status_change",
      sessionId: this.fixtureSessionId(),
      status: "running",
      at: Date.now(),
    });
    // Replay a short assistant reply so the composer feels alive.
    this.schedule(
      [
        [
          420,
          {
            type: "message_delta",
            sessionId: this.fixtureSessionId(),
            messageId: `m-a-${Date.now()}`,
            role: "assistant",
            channel: "text",
            delta: "（演示模式）这是 MockAdapter 的回复。切换到 RealAdapter 会走真实 harness。",
            at: Date.now() + 420,
          },
        ],
        [
          200,
          {
            type: "status_change",
            sessionId: this.fixtureSessionId(),
            status: "completed",
            at: Date.now() + 620,
          },
        ],
      ],
      0,
    );
  }

  async searchFiles(query: string): Promise<FileAttachment[]> {
    const q = query.trim().toLowerCase();
    return MOCK_FILES.filter((f) => !q || f.toLowerCase().includes(q))
      .slice(0, 20)
      .map((path) => ({
        path,
        name: path.split("/").at(-1) ?? path,
        kind: "file" as const,
      }));
  }

  async listFiles(): Promise<string[]> {
    return [
      ...MOCK_FILES,
      "src/components/sidebar/Sidebar.tsx",
      "src/components/workpanel/FilesPanel.tsx",
      "src/lib/highlight.ts",
      "README.md",
    ];
  }

  async getGitBranch(): Promise<string | null> {
    return "main";
  }

  cancel(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.emit?.({
      type: "status_change",
      sessionId: this.fixtureSessionId(),
      status: "idle",
      at: Date.now(),
    });
  }

  decide(approvalId: string, decision: ApprovalDecision): void {
    const emit = this.emit;
    if (!emit) return;
    emit({
      type: "approval_resolved",
      sessionId: this.fixtureSessionId(),
      approvalId,
      decision,
      at: Date.now(),
    });

    if (decision === "accept" || decision === "accept_session") {
      this.schedule(AFTER_APPROVAL, 0);
    } else {
      emit({
        type: "tool_call_end",
        sessionId: this.fixtureSessionId(),
        callId: "call_bash_1",
        ok: false,
        summary: "declined by user",
        durationMs: 0,
        at: Date.now(),
      });
      emit({
        type: "status_change",
        sessionId: this.fixtureSessionId(),
        status: "idle",
        at: Date.now(),
      });
    }
  }

  refreshDiff(): void {
    /* deterministic fixture: diff is emitted by the script */
  }

  terminalInput(_terminalId: string, data: string): void {
    // Echo input back so the mock terminal is visibly interactive.
    this.emit?.({
      type: "terminal_output",
      terminalId: "term-1",
      data,
      at: Date.now(),
    });
  }

  terminalResize(): void {
    /* no-op in mock */
  }

  /* ---------------- demo triggers ---------------- */

  /** The mock shell: announce its id so the UI binds to it like the real one. */
  ensureTerminal(): void {
    if (this.terminalAnnounced) return;
    this.terminalAnnounced = true;
    this.emit?.({ type: "terminal_created", terminalId: "term-1", at: Date.now() });
  }

  /** Replay the failing run (bound to a UI menu item). */
  showFailure(): void {
    this.schedule(FAILURE_SCRIPT, 0);
  }

  /** Re-run the whole script from the top. */
  replay(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.start(this.emit ?? (() => {}));
  }

  /* ---------------- internals ---------------- */

  private fixtureSessionId(): string {
    return "s-1a2b3c";
  }

  private schedule(script: Array<[number, HarnessEvent]>, baseDelay: number): void {
    let acc = baseDelay;
    for (const [delay, event] of script) {
      acc += delay;
      const t = setTimeout(() => {
        this.timers.delete(t);
        if (this.stopped) return;
        this.emit?.(event);
      }, acc);
      this.timers.add(t);
    }
    this.cursor += script.length;
  }
}
