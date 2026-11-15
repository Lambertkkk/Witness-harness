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
  /** Selected option index: 0=yes, 1=no, 2=always. */
  selected: 0 | 1 | 2;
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
  contextWindow = 200_000;
  provider = "";
  model = "";
  branch = "";
  permissionMode = "";

  /** The user's prompt for the current turn. */
  userPrompt = "";

  thinking: ThinkingState | null = null;
  /** Ctrl+O toggles global expansion of thought + tool bodies. */
  expanded = false;

  tools: ToolRun[] = [];
  private toolIndex = new Map<string, ToolRun>();

  confirm: ConfirmState | null = null;

  /** Streaming assistant text buffer (rendered above the composer). */
  answer = "";

  /** Set while an agent run is in flight. */
  running = false;

  /** Restart the per-turn view. */
  beginTurn(userPrompt: string): void {
    this.userPrompt = userPrompt;
    this.thinking = null;
    this.tools = [];
    this.toolIndex.clear();
    this.confirm = null;
    this.answer = "";
    this.running = true;
  }

  endTurn(): void {
    this.running = false;
    this.confirm = null;
    if (this.thinking) {
      this.thinking.durationMs = Date.now() - this.thinking.startedAt;
      this.thinking.collapsed = true;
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
