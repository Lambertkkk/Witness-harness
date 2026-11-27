/**
 * View state for the Swiss-minimal TUI (ADR 0018).
 *
 * This is NOT agent state (that lives in the session event log). It only holds
 * what the renderer needs to draw the current frame: the live thinking buffer,
 * running tools, the pending diff, and the HITL confirmation.
 */

export type ToolStatus = "running" | "ok" | "error";

export type ToolRun = {
  callId: string;
  /** Lowercase short verb: read / edit / exec / search / list / glob. */
  name: string;
  /** Target path or command, secondary color. */
  target: string;
  status: ToolStatus;
  startedAt: number;
  endedAt?: number;
  /** Output or diff body lines, already formatted. */
  body?: DiffLine[] | string[];
  /** +12 / -4 counters for the right-aligned summary. */
  added?: number;
  removed?: number;
};

export type DiffLine =
  | { kind: "add"; text: string; lineNo?: number }
  | { kind: "del"; text: string; lineNo?: number }
  | { kind: "ctx"; text: string; lineNo?: number };

export type ConfirmState = {
  summary: string;
  /** Selected option index: 0=yes, 1=no, 2=always, 3=cancel. */
  selected: 0 | 1 | 2 | 3;
};

export type CompletionState = {
  items: { label: string; hint?: string }[];
  selected: number;
  hintLine?: string;
};

export type ThinkingState = {
  text: string;
  startedAt: number;
  /** Collapsed to one line after it finishes. */
  collapsed: boolean;
  durationMs?: number;
};

export class ViewState {
  /** Context usage for the header. */
  tokens = 0;
  /** 0 = unknown: the header shows the bare token count, never a fake % (ADR 0023). */
  contextWindow = 0;
  provider = "";
  model = "";
  branch = "";
  permissionMode = "";

  /** The user's prompt for the current turn. */
  userPrompt = "";

  thinking: ThinkingState | null = null;
  /** Ctrl+R toggles global expansion of thought + tool bodies. */
  expanded = false;
  /**
   * ADR 0021: max WRAPPED lines of live reasoning before it folds itself.
   * 0 = no line-based folding. Set by the CLI from `cfg.thinkingMaxLines`
   * (or 0 when `cfg.foldReasoning` is off).
   */
  thinkingMaxLines = 6;
  /** Master switch: when false, reasoning is never folded (ADR 0021). */
  foldReasoning = true;

  tools: ToolRun[] = [];
  private toolIndex = new Map<string, ToolRun>();

  confirm: ConfirmState | null = null;
  completion: CompletionState | null = null;

  /** Streaming assistant text buffer (rendered above the composer). */
  answer = "";

  /** Set while an agent run is in flight. */
  running = false;

  /**
   * Wall-clock start of the current turn. The header renders a live elapsed
   * counter from it (ADR 0023) so a long turn is never mistaken for a hang.
   */
  startedAt = 0;

  /**
   * Last `waiting` heartbeat from the loop: how long the current phase has been
   * quiet and which phase it is. Rendered as one quiet line so a 60s model
   * stall reads as "still working", not "frozen" (ADR 0023).
   */
  waiting: { waitedMs: number; phase: "stream" | "tool" } | null = null;

  /** Restart the per-turn view. */
  beginTurn(userPrompt: string): void {
    this.userPrompt = userPrompt;
    this.thinking = null;
    this.tools = [];
    this.toolIndex.clear();
    this.confirm = null;
    this.completion = null;
    this.answer = "";
    this.running = true;
    this.startedAt = Date.now();
    this.waiting = null;
  }

  endTurn(): void {
    this.running = false;
    this.confirm = null;
    this.waiting = null;
    if (this.thinking) {
      this.thinking.durationMs = Date.now() - this.thinking.startedAt;
      // HARNESS_FOLD_REASONING=off used to be a dead config: endTurn() folded
      // unconditionally. Honour the master switch here (ADR 0021).
      this.thinking.collapsed = this.foldReasoning;
    }
    for (const t of this.tools) {
      if (t.status === "running") {
        t.status = "ok";
        t.endedAt = Date.now();
      }
    }
  }

  appendThinking(delta: string): void {
    if (!this.thinking) {
      this.thinking = { text: "", startedAt: Date.now(), collapsed: false };
    }
    this.thinking.text += delta;
  }

  appendAnswer(delta: string): void {
    this.answer += delta;
  }

  startTool(callId: string, name: string, target: string): ToolRun {
    const t: ToolRun = {
      callId,
      name,
      target,
      status: "running",
      startedAt: Date.now(),
    };
    this.tools.push(t);
    this.toolIndex.set(callId, t);
    return t;
  }

  finishTool(
    callId: string,
    status: ToolStatus,
    opts: {
      body?: DiffLine[] | string[];
      added?: number;
      removed?: number;
    } = {},
  ): void {
    const t = this.toolIndex.get(callId);
    if (!t) return;
    t.status = status;
    t.endedAt = Date.now();
    if (opts.body) t.body = opts.body;
    if (opts.added !== undefined) t.added = opts.added;
    if (opts.removed !== undefined) t.removed = opts.removed;
  }

  tool(callId: string): ToolRun | undefined {
    return this.toolIndex.get(callId);
  }

  toggleExpanded(): boolean {
    this.expanded = !this.expanded;
    return this.expanded;
  }
}
