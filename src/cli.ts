#!/usr/bin/env node
import { Command } from "commander";
import pc from "picocolors";
import {
  createInterface,
  emitKeypressEvents,
  type Interface as RLInterface,
} from "node:readline";
import { stdin as input, stdout as output } from "node:process";
import { Writable } from "node:stream";
import type {
  ApprovalDecision,
  ApprovalAnswer,
  CallId,
  Config,
  Provider,
  StreamEvent,
} from "./core/types.js";
import {
  loadConfig,
  requireApiKey,
  PROVIDERS,
  switchProvider,
  applyProfile,
  harnessRootEnvPath,
  assertSafeBaseURL,
} from "./core/config.js";
import {
  ENDPOINT_PRESETS,
  type EndpointPresetId,
  loadUserConfig,
  saveUserConfig,
  getUserProfile,
  upsertUserProfile,
  removeUserProfile,
  saveKeyToEnvFile,
  userConfigPath,
} from "./core/user-config.js";
import {
  builtinModels,
  defaultModelFor,
  fetchModels,
  providerAlias,
  resolveModel,
  validModelId,
  type ModelInfo,
} from "./core/models.js";
import { Session } from "./core/session.js";
import { AgentLoop } from "./core/loop.js";
import { ContextManager } from "./core/compression.js";
import { decideInterrupt } from "./core/interrupt.js";
import { UsageTracker } from "./core/usage.js";
import { buildTools } from "./tools/index.js";
import { sweepSpillDir, sweepDirectory } from "./tools/helpers.js";
import { renderMarkdown } from "./tools/markdown.js";
import { SkillRegistry } from "./core/skills.js";
import { McpClient } from "./core/mcp.js";
import {
  loadInstructionSources,
  globalInstructionsFile,
} from "./core/prompt.js";
import { ShadowRepo, undoLastTurn } from "./core/checkpoint.js";
import { DeepSeekAdapter } from "./llm/deepseek.js";
import { buildSymbolMap } from "./core/symbols.js";
import { uploadFile, fileBlock, detectAttachment } from "./core/files.js";
import type { ContentBlock } from "./core/types.js";
import { ViewState } from "./ui/state.js";
import { T, G, MARGIN, setColorEnabled, bold, width } from "./ui/theme.js";
import {
  renderHeader,
  renderUserInput,
  renderThinking,
  renderTools,
  renderConfirm,
  renderCompletions,
  renderComposer,
  renderFooter,
  renderWelcome,
  renderWaiting,
  composerPrompt,
} from "./ui/ui.js";
import {
  SLASH_COMMANDS,
  matchSlashCommands,
  resolveTabCompletion,
  windowCompletions,
} from "./ui/completion.js";
import {
  drawRegion,
  INITIAL_PAINT_STATE,
  type PaintState,
} from "./ui/paint.js";
import { installTerminalGuards } from "./ui/events.js";
import { runDemo } from "./ui/demo.js";
import {
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
  statSync,
} from "node:fs";
import { join, dirname, resolve } from "node:path";

type Mode = "interactive" | "json" | "print";

// ADR 0018: TrueColor is on unless explicitly disabled. NO_COLOR / FORCE_COLOR=0
// keep `--json` / `--print` / piped output plain text.
setColorEnabled(
  process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== "0",
);

const TERM_COLS = (): number => {
  // stdout.columns is undefined when not a TTY (pipes, CI, tests). Fall back to
  // the COLUMNS env var before the 100 default so headless/narrow layouts and
  // tests can control the width.
  const fromStdout = (output as unknown as { columns?: number }).columns;
  if (fromStdout && fromStdout > 0) return fromStdout;
  const fromEnv = Number(process.env.COLUMNS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return 100;
};

// ---------- Helpers ----------

function humanTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function truncate(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  if (one.length <= n) return one;
  // Slice on code points so a multi-byte char is never cut in half.
  const chars = [...one];
  return chars.length > n ? chars.slice(0, n).join("") + "…" : one;
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

/** ADR 0046: delegate to the single grapheme-aware implementation. */
function displayWidth(s: string): number {
  return width(s);
}

/**
 * ADR 0017 — recognize what the user just dropped/pasted (delegates to
 * core/files so the logic is unit-testable without booting the CLI).
 */
export { detectAttachment } from "./core/files.js";

// ---------- Headless sinks ----------

function jsonSink(): (e: StreamEvent) => void {
  return (e) => output.write(JSON.stringify(e) + "\n");
}

function printSink(): (e: StreamEvent) => void {
  let open = false;
  return (e) => {
    if (e.type === "text_delta") {
      output.write(e.delta);
      open = true;
    } else if (open && (e.type === "turn_end" || e.type === "agent_end")) {
      output.write("\n");
      open = false;
    } else if (e.type === "error") output.write(`Error: ${e.message}\n`);
    else if (e.type === "failure")
      process.stderr.write(
        `x 运行失败（${e.kind}）：${e.message}\n  → ${e.advice}\n`,
      );
    else if (e.type === "retry")
      process.stderr.write(
        `~ 重试 ${e.attempt}/${e.maxRetries}（${(e.delayMs / 1000).toFixed(1)}s）\n`,
      );
    else if (e.type === "notice")
      process.stderr.write(`${e.level === "warn" ? "!" : "·"} ${e.message}\n`);
    else if (e.type === "truncated")
      process.stderr.write(`! 输出被截断（finish_reason=${e.finishReason}）\n`);
  };
}

// ---------- Session state ----------

class InteractiveState {
  readonly sessionApprovals = new Set<string>();
  /** When true (danger-full-access / /full-access), all approval prompts auto-approve. */
  autoApproveAll = false;
  /** GET /models results from the last `/models` refresh (ADR 0022). */
  discoveredModels: { id: string; provider: Provider }[] = [];
  /** Resolver for the HITL confirmation currently awaiting an answer. */
  pendingConfirm: { resolve: (answer: string) => void } | null = null;
  running: AbortController | null = null;
  lastInterruptAt = 0;
  /** When a HITL confirm last resolved — stray duplicate keys are swallowed. */
  lastConfirmAt = 0;
  /** Real TTY (or HARNESS_TTY=1): full in-place painter instead of plain frames. */
  ttyMode = false;
  /** True while inside a terminal bracketed-paste sequence (\x1b[200~ .. \x1b[201~). */
  inPaste = false;
  /** Hook installed by interactive() to discard queued lines/paste on Ctrl+C abort. */
  onAbortInput: ((clearOnly?: boolean) => boolean) | null = null;
  renderer: Renderer | null = null;
  rl: RLInterface | null = null;
  cfg: Config | null = null;
  session: Session | null = null;
  adapter: DeepSeekAdapter | null = null;
  skills: SkillRegistry | null = null;
  mcp: McpClient | null = null;
  activeSkills: Set<string> = new Set();
  /** P2 live steering: free-text typed while a run is active. */
  private steerQueue: string[] = [];
  pushSteer(text: string): void {
    this.steerQueue.push(text);
  }
  /** Drained by the agent loop at step boundaries (next-step injection). */
  popSteer(): string | undefined {
    return this.steerQueue.shift();
  }
  clearSteer(): void {
    this.steerQueue = [];
  }
  /** Last run that failed, so /retry can re-run the identical prompt. */
  lastFailure: {
    prompt: string;
    kind: string;
    message: string;
    advice: string;
  } | null = null;
  /** Files/URLs attached to the NEXT message (ADR 0017). */
  pendingFiles: {
    kind: "file" | "url";
    /** Local path (file) or URL (url). */
    ref: string;
    /** Resolved DeepSeek file id (filled at send time for local files). */
    fileId?: string;
    filename?: string;
  }[] = [];
  /**
   * Key for "always allow in this session" (ADR 0030).
   *
   * Was `name\0reason` — the EXACT command text — so approving
   * `git push origin feat-1` did not cover `git push origin feat-2`: every push
   * prompted again and `[a] always` read as broken. The tools now pass a
   * coarser `scope`; only fall back to the full reason when none is given.
   */
  signature(name: string, reason: string, scope?: string): string {
    return scope ? `${name}\0${scope}` : `${name}\0${reason}`;
  }
}
const state = new InteractiveState();

// ADR 0023: repaint bookkeeping OUTLIVES individual runs. A per-run painter
// forgets the geometry at every turn boundary and replays frames into
// scrollback (the "scrolling up repeats old chat" bug).
const tuiBuf = {
  /** Full transcript: committed prefix + the current turn's live tail. */
  lines: [] as string[],
  /** Index where the live (rebuilt every frame) part starts. */
  stable: 0,
  pstate: INITIAL_PAINT_STATE as PaintState,
  /** One-shot command output awaiting the next frame. */
  appended: [] as string[],
  /** Composer prompt glyph ("  › " or the multiline "  … "). */
  prompt: "",
};
/** Painter output bypasses the wrapped `output.write` (which queues appends). */
let rawWrite: (s: string) => boolean = (s) => output.write(s);

// ---------- Renderer: clean structured output ----------

class Renderer {
  readonly view = new ViewState();
  private tick = 0;
  private spinTimer: NodeJS.Timeout | undefined;
  private hasFailureDetail = false;
  /** True once the API reported real usage this run (vs char estimates). */
  private gotUsage = false;
  /** Prompt of the run being rendered (for /retry bookkeeping). */
  currentPrompt = "";
  usageTracker: UsageTracker | undefined;

  constructor(private cfg: Config) {
    state.renderer = this;
    state.autoApproveAll = cfg.permissionMode === "danger-full-access";
    this.view.model = cfg.model;
    this.view.provider = cfg.provider;
    this.view.contextWindow = cfg.contextWindow;
    this.view.permissionMode = cfg.permissionMode;
    // ADR 0021: foldReasoning is the master switch; 0 disables line folding.
    this.view.foldReasoning = cfg.foldReasoning;
    this.view.thinkingMaxLines = cfg.foldReasoning ? cfg.thinkingMaxLines : 0;
  }

  /** Live `/fold` changes take effect without restarting the session. */
  setThinkingMaxLines(n: number): void {
    this.view.foldReasoning = n > 0;
    this.view.thinkingMaxLines = n;
    this.paint();
  }

  /** Live `/sandbox` / `/full-access` changes update the footer immediately. */
  setPermissionMode(mode: Config["permissionMode"]): void {
    this.view.permissionMode = mode;
    this.paint();
  }

  reset(): void {
    this.gotUsage = false;
    this.hasFailureDetail = false;
    this.currentPrompt = "";
    this.tailOffset = 0;
    this.flushAllPending = false;
    this.view.expanded = false;
    this.view.userPrompt = "";
    this.view.answer = "";
    this.view.thinking = null;
    this.view.tools = [];
    this.view.confirm = null;
    this.view.running = false;
    this.view.tokens = 0;
    this.view.waiting = null;
  }

  /**
   * One animation frame (ADR 0023).
   *
   * TTY: the painter owns the live region INCLUDING the input line (readline
   * writes to a detached sink), counts real terminal ROWS (not logical lines)
   * and pages a long turn's oldest lines into scrollback — the region can
   * never outgrow the screen, so a repaint can never touch scrollback.
   * Pipes/tests: plain frames appended to the stream, as before.
   */
  private paintedLines = 0;
  /** Pending throttled repaint (coalesces bursts of streaming deltas). */
  private paintTimer: NodeJS.Timeout | undefined;
  private static readonly PAINT_MIN_MS = 33;
  /** Last terminal width we painted at; a change invalidates row accounting. */
  private lastCols = 0;

  /**
   * Terminal was resized. Wrapped rows were counted at the OLD width, so the
   * cursor-up amount for the next frame is wrong and would smear the previous
   * frame or eat scrollback.
   *
   * Order matters: erase the OLD frame using the OLD geometry FIRST, then reset
   * the row accounting. Resetting first makes the painter believe nothing is on
   * screen, so it redraws the whole live region BELOW the stale one — the
   * "clone/ghost" smear (ADR 0028).
   */
  onResize(): void {
    if (!state.ttyMode) return;
    const cols = TERM_COLS();
    if (cols === this.lastCols) return;
    this.lastCols = cols;

    // 1. Rewind over the rows we painted last frame (old width's row count) and
    //    wipe from the top of the frame to the bottom of the screen.
    const back = tuiBuf.pstate.aboveRows;
    if (back > 0) rawWrite(`\x1b[${back}A`);
    rawWrite("\r\x1b[J");

    // 2. Only now forget the GEOMETRY, but NOT the flush cursor (ADR 0032).
    //
    // Resetting `flushed` to 0 made the painter believe nothing of this turn had
    // ever been committed, so the very next frame re-emitted the entire
    // transcript from the user prompt onward. The rows above were already in
    // scrollback and `\x1b[J` cannot reach them, so the turn appeared twice:
    // once as scrollback, once as a fresh copy below it.
    tuiBuf.pstate = { aboveRows: 0, flushed: tuiBuf.pstate.flushed };
    tuiBuf.lines.length = Math.max(tuiBuf.pstate.flushed, tuiBuf.stable);
    this.paintNow();
  }

  paint(): void {
    if (!state.ttyMode) {
      this.paintPlain();
      return;
    }
    // Coalesce: a fast stream can deliver a delta every few ms, and each frame
    // is a full erase + redraw. Without throttling the terminal is asked to
    // present ~50-100 frames/s, which shows up as flicker. One frame per
    // PAINT_MIN_MS is indistinguishable from realtime and far calmer.
    if (this.paintTimer) return;
    this.paintTimer = setTimeout(() => {
      this.paintTimer = undefined;
      this.paintTty();
    }, Renderer.PAINT_MIN_MS);
    this.paintTimer.unref?.();
  }

  /** Draw immediately, bypassing the throttle (turn boundaries, HITL, exit). */
  paintNow(): void {
    if (this.paintTimer) {
      clearTimeout(this.paintTimer);
      this.paintTimer = undefined;
    }
    if (state.ttyMode) this.paintTty();
    else this.paintPlain();
  }

  /** The current turn's transcript, rebuilt each frame from the view state. */
  private liveLines(): string[] {
    const v = this.view;
    const out: string[] = [];
    if (v.userPrompt) out.push(...renderUserInput(v.userPrompt));
    out.push(...renderThinking(v, this.tick));
    out.push(...renderTools(v, this.tick));
    if (v.answer) {
      const rendered = renderMarkdown(v.answer, {
        cols: TERM_COLS(),
        streaming: v.running,
      });
      for (const l of rendered.split("\n")) {
        out.push(l ? MARGIN + l : "");
      }
      out.push("");
    }
    return out;
  }

  private paintTty(): void {
    const cols = TERM_COLS();
    // Remember the width this frame was laid out at; `onResize` compares
    // against it to decide whether the cached row geometry is still valid.
    this.lastCols = cols;
    const rows = process.stdout.rows ?? 24;
    const v = this.view;
    // Rebuild the live tail in place. `tailOffset` lines of the view's
    // transcript are already committed to scrollback (flushTurn) and must not
    // be re-added — that would duplicate the turn below its scrollback copy.
    const live = this.liveLines();
    const base = tuiBuf.stable;
    const off = Math.min(this.tailOffset, live.length);
    for (let i = off; i < live.length; i++)
      tuiBuf.lines[base + (i - off)] = live[i]!;
    tuiBuf.lines.length = Math.max(
      tuiBuf.pstate.flushed,
      base + (live.length - off),
    );

    const rl = state.rl as unknown as { line?: string; cursor?: number } | null;
    const { text, next } = drawRegion({
      durable: tuiBuf.lines,
      above: v.confirm
        ? renderConfirm(v.confirm)
        : [...renderHeader(v, cols, this.tick), ...renderWaiting(v)],
      below: [
        ...(v.completion
          ? [
              ...renderCompletions(
                v.completion.items,
                v.completion.selected,
                cols,
              ),
              ...(v.completion.hintLine ? [v.completion.hintLine] : []),
            ]
          : []),
        renderFooter(v.permissionMode || "workspace-write"),
      ],
      append: tuiBuf.appended.splice(0),
      prompt: tuiBuf.prompt,
      input: rl?.line ?? "",
      inputCursor: rl?.cursor ?? 0,
      cols,
      rows,
      prev: tuiBuf.pstate,
      flushAll: this.flushAllPending,
    });
    if (this.flushAllPending) {
      this.flushAllPending = false;
      tuiBuf.stable = tuiBuf.lines.length;
    }
    tuiBuf.pstate = next;
    rawWrite(text);
  }

  /** Commit the live turn to scrollback at a turn boundary. */
  private flushAllPending = false;
  /** Lines of the view transcript already committed by flushTurn. */
  private tailOffset = 0;
  flushTurn(): void {
    this.flushAllPending = true;
    this.paintNow();
    this.tailOffset = this.liveLines().length;
  }

  private paintPlain(): void {
    const cols = TERM_COLS();
    const v = this.view;
    const out: string[] = [];
    out.push(...renderHeader(v, cols, this.tick), "");
    out.push(...this.liveLines());
    if (v.confirm) out.push(...renderConfirm(v.confirm));
    out.push(...renderWaiting(v));
    out.push(...renderComposer(v.expanded, cols));
    out.push(renderFooter(v.permissionMode || "workspace-write"));

    const lines = out;
    const buf: string[] = [];
    // Move to the first line of our region and rewrite it line by line.
    // Scrollback above stays intact; trailing spaces are never emitted.
    if (this.paintedLines > 0) buf.push(`\x1b[${this.paintedLines}A\r`);
    for (const l of lines) buf.push("\x1b[2K" + l + "\n");
    if (this.paintedLines > lines.length) buf.push("\x1b[J");
    output.write(buf.join(""));
    this.paintedLines = lines.length;
  }

  private startSpin(): void {
    if (this.spinTimer) return;
    this.spinTimer = setInterval(() => {
      this.tick++;
      this.paint();
    }, 90);
    this.spinTimer.unref();
  }

  private stopSpin(): void {
    if (!this.spinTimer) return;
    clearInterval(this.spinTimer);
    this.spinTimer = undefined;
  }

  /** Ctrl+O: expand/collapse thinking and tool bodies. */
  toggleReasoning(): void {
    this.view.toggleExpanded();
    this.paintNow();
  }

  /**
   * HITL (ADR 0018): freeze the spinner while a confirmation is on screen.
   * A 90ms repaint used to erase the approval prompt and the echoed key, which
   * made the highlighted `[y] yes` option impossible to pick. The confirm
   * block is now authoritative: navigation moves `selected`, Enter submits it.
   */
  beginConfirm(summary: string): void {
    this.stopSpin();
    this.view.confirm = { summary, selected: 0 };
    this.paintNow();
  }

  moveConfirm(delta: number): void {
    const c = this.view.confirm;
    if (!c) return;
    // ADR 0031: there are FOUR options now; % 3 made `[c] cancel` unreachable
    // by keyboard even though it was drawn on screen.
    c.selected = ((((c.selected + delta) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
    this.paintNow();
  }

  confirmSelected(): 0 | 1 | 2 | 3 {
    return this.view.confirm?.selected ?? 0;
  }

  endConfirm(): void {
    this.view.confirm = null;
    this.paintNow();
    if (this.view.running) this.startSpin();
  }

  handle(e: StreamEvent): void {
    const v = this.view;
    // Any real event ends the "waiting" spell: the heartbeat line is transient.
    if (e.type !== "waiting" && v.waiting) v.waiting = null;
    switch (e.type) {
      case "agent_start":
        this.startSpin();
        break;

      case "turn_start":
        // Fresh turn: commit any post-run tail lines, then reset the live view.
        this.flushTurn();
        this.tailOffset = 0;
        v.beginTurn(e.prompt ?? (this.currentPrompt || v.userPrompt));
        this.paint();
        break;

      case "reasoning_delta":
        v.appendThinking(e.delta);
        this.paint();
        break;

      case "text_delta":
        v.appendAnswer(e.delta);
        this.paint();
        break;

      case "tool_start": {
        // Tool names are normalized to short lowercase verbs.
        const short = SHORT_TOOL[e.name] ?? e.name;
        const target = shortTarget(e.name, e.args);
        v.startTool(e.callId as string, short, target);
        this.paint();
        break;
      }

      case "tool_end": {
        const t = v.tool(e.callId as string);
        v.finishTool(e.callId as string, e.ok ? "ok" : "error", {
          body: t ? undefined : [e.summary],
        });
        this.paint();
        break;
      }

      case "approval_request":
        v.confirm = { summary: e.reason, selected: 0 };
        this.paint();
        break;

      case "truncated":
        v.appendAnswer(`\n[output truncated: ${e.finishReason}]`);
        this.paint();
        break;

      case "retry":
        v.appendAnswer(
          `\n[retry ${e.attempt}/${e.maxRetries} in ${(e.delayMs / 1000).toFixed(1)}s]`,
        );
        this.paint();
        break;

      case "server_tool":
        break;

      case "waiting":
        // ADR 0014 §5: one quiet line while the model/tools are silent, so a
        // long wait never looks like a dead TUI ("运行到一半就没下文").
        v.waiting = { waitedMs: e.waitedMs, phase: e.phase };
        this.paint();
        break;

      case "usage":
        // ADR 0023: real prompt_tokens = the actual context size. The old
        // char-based estimate was consistently wrong (the "context 显示不准").
        this.gotUsage = true;
        v.tokens = e.inputTokens;
        this.paint();
        break;

      case "notice":
        if (e.level === "warn") v.appendAnswer(`\n[${e.message}]`);
        this.paint();
        break;

      case "subagent_progress":
        break;

      case "subagent_done":
        v.appendAnswer(`\n[explore: ${e.answer.slice(0, 200)}]`);
        this.paint();
        break;

      case "files_created":
        if (e.paths.length) {
          v.appendAnswer(
            `\n[created ${e.paths.length} file(s): ${e.paths.slice(0, 5).join(", ")}]`,
          );
          this.paint();
        }
        break;

      case "failure":
        this.hasFailureDetail = true;
        state.lastFailure = {
          prompt: this.currentPrompt,
          kind: e.kind,
          message: e.message,
          advice: e.advice,
        };
        v.appendAnswer(
          `\n[failed: ${e.kind}] ${e.message}\n${e.advice}\n/retry to run it again`,
        );
        this.paint();
        break;

      case "turn_end":
        // ADR 0023: only estimate from chars when the API never reported usage.
        if (!this.gotUsage && state.session)
          v.tokens = new ContextManager(this.cfg).estimateTokens(state.session);
        v.endTurn();
        this.flushTurn();
        break;

      case "agent_end":
        this.stopSpin();
        if (e.reason === "completed") state.lastFailure = null;
        if (e.reason === "budget")
          v.appendAnswer(
            "\n[step budget exhausted: 5 auto-continues used] type 继续 to keep going",
          );
        this.flushTurn();
        break;

      case "error":
        v.appendAnswer(`\n[error] ${e.message}`);
        this.paint();
        break;
    }
  }

  onTodos(todos: { content: string; status: string }[]): void {
    const done = todos.filter((t) => t.status === "completed").length;
    this.view.appendAnswer(`\n[todos ${done}/${todos.length}]`);
    this.paint();
  }
}

/** Map verbose tool names to the terse Swiss verbs. */
const SHORT_TOOL: Record<string, string> = {
  read_file: "read",
  write_file: "write",
  edit_file: "edit",
  list_dir: "list",
  grep: "search",
  glob: "glob",
  bash: "exec",
  run_script: "script",
  todo_write: "todo",
  explore: "explore",
  web_search: "search",
  web_fetch: "fetch",
};

/** Best-effort short target for the tool header line. */
function shortTarget(name: string, rawArgs: string): string {
  try {
    const a = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
    const pick =
      (a["path"] as string) ??
      (a["command"] as string) ??
      (a["pattern"] as string) ??
      (a["url"] as string) ??
      (a["objective"] as string) ??
      "";
    if (name === "edit_file" || name === "write_file") return String(pick);
    if (name === "read_file" && a["offset"])
      return `${pick}:${a["offset"]}${a["limit"] ? `-${Number(a["offset"]) + Number(a["limit"]) - 1}` : ""}`;
    return String(pick);
  } catch {
    return rawArgs.slice(0, 60);
  }
}

// ---------- Approval ----------

/**
 * HITL approval (ADR 0006 + ADR 0018).
 *
 * The TUI draws a selectable `[y] yes / [n] no / [a] always` block. It used to
 * be decorative: the answer still came from `rl.question()` while the 90ms
 * spinner repainted the live region, erasing the prompt and the echoed key.
 * Worse, Enter on the highlighted `yes` produced an empty string, which the
 * old parser mapped to "decline" — so `yes` could never be selected. Now:
 *   - the spinner is frozen while the block is up (`beginConfirm`);
 *   - y / n / a resolve immediately (single key, no Enter needed);
 *   - Tab / arrows move the highlight, Enter submits the highlighted option;
 *   - piped/headless stdin still works through the shared `line` handler.
 */
async function askInteractive(
  _callId: CallId,
  name: string,
  reason: string,
  opts?: { scope?: string },
): Promise<ApprovalAnswer> {
  if (state.autoApproveAll) {
    return { decision: "accept_session" };
  }
  const rl = state.rl;
  if (!rl) return { decision: "decline" };
  const sig = state.signature(name, reason, opts?.scope);
  if (state.sessionApprovals.has(sig)) {
    output.write(pc.dim("  · 本会话已允许，自动放行\n"));
    return { decision: "accept_session" };
  }

  const renderer = state.renderer;
  const tty = state.ttyMode;
  renderer?.beginConfirm(reason);

  // TTY: the painter already draws `confirm …` + `allow execution? ›[y] yes
  // [n] no [a] always` (renderConfirm). Printing a second hint line here both
  // duplicated the instructions and injected a raw write into the middle of
  // the painted region, desyncing the cursor geometry.
  // Piped stdin (tests / headless) emits no keypress events, so it keeps the
  // legacy `[y允许 ...]` text to stay readable and greppable there.
  if (!tty) {
    output.write(
      pc.bold(pc.yellow(`  ? ${reason} `)) +
        pc.dim("[") +
        pc.green("y") +
        pc.dim("允许 / ") +
        pc.cyan("a") +
        pc.dim("本会话允许 / ") +
        pc.red("n") +
        pc.dim("拒绝] "),
    );
  }

  let detachKeys: (() => void) | undefined;
  const answer = await new Promise<string>((resolve) => {
    state.pendingConfirm = { resolve };

    if (tty) {
      const onKey = (
        s: string | undefined,
        key: { name?: string; shift?: boolean; ctrl?: boolean },
      ) => {
        if (state.pendingConfirm?.resolve !== resolve) return;
        const k = key?.name;
        const ch = (s ?? "").toLowerCase();
        // Never treat bracketed-paste markers or pasted characters as a single-key confirm.
        if (state.inPaste || k === "paste-start" || k === "paste-end") return;

        // Enter is handled by the `line` event: it submits the highlighted
        // option. An empty answer no longer means "decline".
        if (k === "return" || k === "enter" || key?.ctrl) return;

        if (
          k === "tab" ||
          k === "left" ||
          k === "right" ||
          k === "up" ||
          k === "down"
        ) {
          const back =
            k === "left" || k === "up" || (k === "tab" && key?.shift);
          renderer?.moveConfirm(back ? -1 : 1);
          clearConfirmEcho(rl);
          return;
        }
        // ADR 0042: only single-key answers are consumed here. Any other
        // text is the user's free-form refusal guidance (ADR 0030) and must
        // reach readline — clearing it silently turned "no, do X instead"
        // into an empty answer, which the renderer maps to ACCEPT.
        if (ch === "y" || ch === "n" || ch === "a" || ch === "c") {
          clearConfirmEcho(rl);
          resolve(ch);
        } else if (k === "escape") {
          clearConfirmEcho(rl);
          resolve("n");
        }
      };
      input.on("keypress", onKey);
      detachKeys = () => input.off("keypress", onKey);
    }
  });

  detachKeys?.();
  state.pendingConfirm = null;
  state.lastConfirmAt = Date.now();
  const selected = renderer?.confirmSelected() ?? 0;
  renderer?.endConfirm();
  rl.setPrompt(pc.cyan("❯ "));
  rl.prompt();

  const a = answer.trim().toLowerCase();
  const raw = answer.trim();
  // ADR 0030: "decline with guidance". A plain "no" leaves the model guessing,
  // so it retries three variations of the same bad idea. Any OTHER free text is
  // taken as the user's instruction and handed to the model verbatim — typing
  // "不要删，改成移到 .bak" is faster than declining and re-prompting.
  const isCanned =
    a === "" ||
    ["y", "yes", "n", "no", "a", "always", "c", "cancel"].includes(a);
  const decision: ApprovalDecision =
    a === ""
      ? selected === 0
        ? "accept"
        : selected === 1
          ? "decline"
          : selected === 2
            ? "accept_session"
            : "cancel"
      : a === "y" || a === "yes"
        ? "accept"
        : a === "a" || a === "always"
          ? "accept_session"
          : a === "c" || a === "cancel"
            ? "cancel"
            : "decline";
  if (decision === "accept_session") state.sessionApprovals.add(sig);
  // Free text implies a refusal plus guidance.
  if (!isCanned) return { decision: "decline", feedback: raw };
  return { decision };
}

/** Erase the character readline echoed for a single-key confirmation. */
function clearConfirmEcho(rl: RLInterface): void {
  const edit = rl as unknown as { line: string; cursor: number };
  edit.line = "";
  edit.cursor = 0;
  // TTY painter mode: readline writes to a sink and the composer is redrawn
  // from rl.line — a raw erase would land inside the painted region.
  if (state.ttyMode) return;
  output.write("\r\x1b[2K");
}

function askJson(): Promise<ApprovalAnswer> {
  if (state.autoApproveAll) {
    return Promise.resolve({ decision: "accept_session" });
  }
  return Promise.resolve({
    decision: "decline",
    feedback:
      "非交互式 (headless) 模式无法进行人工审批交互，敏感操作已自动拒绝",
  });
}

// ---------- Runs ----------

async function runOnce(
  cfg: Config,
  session: Session,
  prompt: string,
  mode: Mode,
  opts: { resumeLastUserTurn?: boolean } = {},
): Promise<void> {
  const renderer = mode === "interactive" ? new Renderer(cfg) : undefined;
  if (renderer) renderer.currentPrompt = prompt;
  const sink =
    mode === "json"
      ? jsonSink()
      : mode === "print"
        ? printSink()
        : (e: StreamEvent) => renderer?.handle(e);
  const controller = new AbortController();
  if (mode === "interactive") {
    state.running = controller;
    state.cfg = cfg;
    state.session = session;
  }

  const mcpTools = state.mcp?.getTools() ?? [];
  const skillSections = state.skills?.formatForPrompt([...state.activeSkills])
    ? [
        `## 已激活的 Skill\n${state.skills.formatForPrompt([...state.activeSkills])}`,
      ]
    : [];

  // ADR 0017: resolve attachments BEFORE the run. Local files are uploaded and
  // parsed (this blocks — parsing is synchronous server-side); URLs are left to
  // deepseek_read_url, which the model invokes itself.
  const attachments: ContentBlock[] = [];
  let effectivePrompt = prompt;
  if (mode === "interactive" && state.pendingFiles.length) {
    const pending = [...state.pendingFiles];
    state.pendingFiles = [];
    for (const p of pending) {
      if (p.kind === "url") {
        // Append the URL to the prompt text; deepseek_read_url picks it up.
        effectivePrompt = `${effectivePrompt}\n\n参考链接：${p.ref}`;
        continue;
      }
      output.write(pc.dim(`  ^ 上传中：${truncate(p.ref, 60)} …\n`));
      try {
        const up = await uploadFile({
          apiKey: cfg.apiKey,
          baseURL: cfg.baseURL,
          path: p.ref,
          signal: controller.signal,
        });
        attachments.push(fileBlock(up));
        output.write(
          pc.green(
            `  + 已解析 ${up.filename}（${up.purpose}，${Math.round(up.bytes / 1024)}KB）\n`,
          ),
        );
      } catch (e) {
        output.write(pc.red(`  x ${(e as Error).message}\n`));
      }
    }
  }

  if (
    !state.adapter ||
    state.adapter.cfg.provider !== cfg.provider ||
    state.adapter.cfg.baseURL !== cfg.baseURL ||
    state.adapter.cfg.apiKey !== cfg.apiKey ||
    state.adapter.cfg.model !== cfg.model
  ) {
    state.adapter = new DeepSeekAdapter(cfg, { sessionId: session.id });
  }

  const loop = new AgentLoop(cfg, session, mcpTools, skillSections, {
    adapter: state.adapter,
  });
  if (renderer) renderer.usageTracker = loop.usage;
  try {
    await loop.run({
      prompt: effectivePrompt,
      // ADR 0017: pending files become `file` blocks on the first user message.
      ...(attachments.length ? { attachments } : {}),
      signal: controller.signal,
      // ADR 0030: let a "cancel" answer stop the whole run from inside the loop.
      requestAbort: () => controller.abort(),
      askApproval: mode === "interactive" ? askInteractive : askJson,
      // P2 live steering: expose the interactive state's steering queue so the
      // loop can drain it at step boundaries mid-run.
      steering: mode === "interactive" ? () => state.popSteer() : undefined,
      onEvent: sink,
      onTodos: (t) => renderer?.onTodos(t),
      resumeLastUserTurn: opts.resumeLastUserTurn,
    });
  } finally {
    if (state.running === controller) state.running = null;
  }
}

// ---------- Welcome screen ----------

/** Human-friendly age for the recent-sessions list. */
function relAge(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "now";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function printBanner(cfg: Config, session: Session): void {
  // ADR 0019: welcome screen built from REAL state (tools/skills/mcp/history),
  // so it tells the user what this session can actually do right now.
  const cols = TERM_COLS();
  const mcpStatuses = state.mcp?.getStatus() ?? [];
  const skills = state.skills?.list() ?? [];
  const recent = Session.list(cfg)
    .filter((s) => (s.id as string) !== (session.id as string))
    .slice(0, 3)
    .map((s) => ({
      id: (s.id as string).slice(0, 8),
      age: relAge(s.createdAt),
    }));

  output.write(
    renderWelcome(
      {
        model: cfg.model,
        provider: cfg.provider,
        permissionMode: cfg.permissionMode,
        thinking: cfg.thinking,
        toolCount: buildTools(cfg).length + (state.mcp?.getTools().length ?? 0),
        cwd: cfg.cwd,
        sessionId: session.id.slice(0, 8),
        skills: skills.map((s) => s.name),
        mcp: mcpStatuses
          .filter((s) => s.connected)
          .map((s) => ({ name: s.name, tools: s.toolCount })),
        recent,
        webMode: cfg.webMode,
      },
      cols,
    ).join("\n"),
  );
  output.write("\n");
}

// ---------- Ctrl+C ----------

function handleSigint(rl: RLInterface): void {
  const { decision, lastInterruptAt } = decideInterrupt({
    running: state.running !== null,
    now: Date.now(),
    lastInterruptAt: state.lastInterruptAt,
  });
  state.lastInterruptAt = lastInterruptAt;
  if (decision.action === "abort") {
    state.onAbortInput?.(false);
    state.clearSteer();
    // ADR 0042: an approval prompt freezes the tool timeout (D91), so its
    // promise would never settle on Ctrl+C. Resolve it as a cancel BEFORE
    // aborting so the loop can unwind instead of hanging forever.
    if (state.pendingConfirm) {
      const pending = state.pendingConfirm;
      state.pendingConfirm = null;
      pending.resolve("c");
    }
    state.running?.abort();
    output.write(pc.yellow("\n^C 已中断（2 秒内再按一次退出）\n"));
    return;
  }
  if (decision.action === "exit") {
    output.write(pc.dim("\n再见\n"));
    rl.close();
    return;
  }
  if (state.onAbortInput?.(true)) {
    output.write(pc.dim("\n^C 已清空当前输入\n"));
    rl.prompt();
    return;
  }
  output.write(pc.dim("\n^C 没有运行中的任务。/exit 或 Ctrl+D 退出\n"));
  rl.prompt();
}

function printSessionList(cfg: Config, currentSessionId: string): void {
  const sessions = Session.listDetailed(cfg);
  if (!sessions.length) {
    output.write(pc.dim("  没有找到任何历史会话。\n"));
    return;
  }

  const limit = 10;
  const shown = sessions.slice(0, limit);
  output.write(
    pc.bold(`\n  历史会话 (共 ${sessions.length} 个，显示最近 ${shown.length} 个)\n\n`),
  );

  for (let i = 0; i < shown.length; i++) {
    const s = shown[i]!;
    const isCurrent = (s.id as string) === currentSessionId;
    const mark = isCurrent ? pc.green("*") : " ";
    const idxStr = pc.cyan(`[${i + 1}]`.padEnd(5));
    const shortId = pc.yellow((s.id as string).slice(0, 8));
    const age = pc.dim(relAge(s.updatedAt ?? s.createdAt).padEnd(6));
    const model = pc.dim((s.model || "unknown").padEnd(16));
    const turns = pc.dim(`${s.turnCount} 轮`.padEnd(6));
    const previewRaw = s.title || s.firstPrompt || "（空会话）";
    const preview = pc.white(truncate(previewRaw, 45));
    const currentTag = isCurrent ? pc.green(" [当前]") : "";

    output.write(
      `  ${mark} ${idxStr} ${shortId}  ${age} ${model} ${turns} ${preview}${currentTag}\n`,
    );
  }

  output.write(
    pc.dim(
      `\n  切换会话：/session <序号或ID前缀>，例如 /session 1 或 /session ${(shown[0]?.id as string).slice(0, 8)}\n\n`,
    ),
  );
}

// ---------- Help ----------

function printHelp(): void {
  const rows: [string, string][] = [
    ...SLASH_COMMANDS.map((c): [string, string] => [c.usage, c.hint]),
    ["Tab", "斜杠命令自动补全"],
    ["Ctrl+R", "展开思维链"],
    ["Ctrl+C", "中断（两次退出）"],
    ["\\ + Enter", "多行输入"],
  ];
  output.write(pc.bold("\n  命令\n"));
  for (const [k, v] of rows)
    output.write(`  ${pc.cyan(k.padEnd(18))} ${pc.dim(v)}\n`);
  output.write("\n");
}

/**
 * ADR 0022: one key unlocks EVERY model on its endpoint. Render a flat list
 * (DeepSeek family first, then LongCat), marking the current id and the key
 * each row uses. `extra` are ids discovered from GET /models.
 */
function printModelList(
  cfg: Config,
  extra: { id: string; provider: Provider }[] = [],
): void {
  const known = new Set(builtinModels().map((m) => m.id));
  const rows: ModelInfo[] = builtinModels();
  for (const e of extra) {
    if (known.has(e.id)) continue;
    known.add(e.id);
    rows.push({
      id: e.id,
      label: "服务端发现",
      provider: e.provider,
      builtin: false,
    });
  }

  output.write(pc.bold("\n  模型（同一 key 下可任选）\n"));
  let last: Provider | "" = "";
  for (const m of rows) {
    if (m.provider !== last) {
      last = m.provider;
      output.write(
        pc.dim(
          `  ── ${PROVIDERS[m.provider].label} · ${PROVIDERS[m.provider].keyEnv}\n`,
        ),
      );
    }
    const cur =
      cfg.provider === m.provider && cfg.model === m.id
        ? pc.green(" ← 当前")
        : "";
    output.write(`    ${pc.cyan(m.id.padEnd(22))} ${pc.dim(m.label)}${cur}\n`);
  }
  const profiles = loadUserConfig().profiles ?? [];
  if (profiles.length) {
    output.write(pc.dim("  ── 自定义模型配置 (~/.witness-harness/config.json)\n"));
    for (const p of profiles) {
      const cur =
        cfg.model === p.model && cfg.baseURL === p.baseURL
          ? pc.green(" ← 当前")
          : "";
      output.write(
        `    ${pc.cyan(p.name.padEnd(22))} ${pc.dim(`${p.model} @ ${p.baseURL}`)}${cur}\n`,
      );
    }
  }
  output.write(
    pc.dim(
      "  /model <id|别名>  直接选模型（也接受 v4.1 / flash / pro / 自定义别名）\n" +
        "  /model longcat | /model deepseek  切到该 provider 的默认模型\n" +
        "  /model add <别名> <baseURL> <modelId> [apiKey]  添加自定义兼容模型\n" +
        "  /model rm <别名>  删除自定义配置 · /config  打开配置向导\n" +
        "  /models  从服务端刷新可用模型列表\n\n",
    ),
  );
}

async function runOnboardingWizard(
  cfg: Config,
  askLine: (prompt: string) => Promise<string>,
): Promise<Config> {
  const choices: EndpointPresetId[] = [
    "deepseek",
    "longcat",
    "opencode-go",
    "openai",
    "openrouter",
    "siliconflow",
    "ollama",
    "custom",
  ];
  output.write(pc.bold("\n  欢迎使用 witness-harness · 模型与 API Key 配置向导\n"));
  output.write(pc.dim("  请选择模型供应商（输入序号，默认 1 = DeepSeek）：\n"));
  choices.forEach((id, idx) => {
    const p = ENDPOINT_PRESETS[id];
    output.write(
      `    ${pc.cyan(`${idx + 1}.`)} ${p.label.padEnd(22)} ${pc.dim(p.defaultModel)}\n`,
    );
  });

  const rawChoice = (await askLine(pc.cyan("  选择 [1-8] (默认 1): "))).trim();
  const choiceIdx = rawChoice ? Number(rawChoice) - 1 : 0;
  const presetId: EndpointPresetId =
    Number.isInteger(choiceIdx) && choiceIdx >= 0 && choiceIdx < choices.length
      ? choices[choiceIdx]!
      : "deepseek";
  const preset = ENDPOINT_PRESETS[presetId];

  const isNative =
    presetId === "deepseek" ||
    presetId === "longcat" ||
    presetId === "opencode-go";
  let baseURL = preset.defaultBaseURL;
  let model = preset.defaultModel;
  if (!isNative) {
    const inUrl = (
      await askLine(pc.cyan(`  Base URL (默认 ${preset.defaultBaseURL}): `))
    ).trim();
    if (inUrl) baseURL = inUrl.replace(/\/+$/, "");
    const inModel = (
      await askLine(pc.cyan(`  Model ID (默认 ${preset.defaultModel}): `))
    ).trim();
    if (inModel) model = inModel;
  } else {
    const inModel = (
      await askLine(pc.cyan(`  Model ID (默认 ${preset.defaultModel}): `))
    ).trim();
    if (inModel) model = inModel;
  }

  if (preset.keyUrl) {
    output.write(pc.dim(`  API Key 获取地址：${preset.keyUrl}\n`));
  }
  let apiKey = "";
  while (true) {
    const rawKey = (
      await askLine(pc.cyan(`  请输入 ${preset.keyEnv} (${preset.keyHint}): `))
    ).trim();
    if (rawKey) {
      apiKey = rawKey;
      break;
    }
    if (preset.keyOptional) {
      apiKey = "ollama";
      break;
    }
    output.write(pc.yellow("  API Key 不能为空，请重新输入（按 Ctrl+C 取消）。\n"));
  }

  const saveTarget = (
    await askLine(
      pc.cyan("  保存位置：1=全局配置 (~/.witness-harness/config.json, 推荐) / 2=.env [1/2]: "),
    )
  ).trim();

  if (saveTarget === "2") {
    const envPath = harnessRootEnvPath();
    saveKeyToEnvFile(envPath, preset.keyEnv, apiKey);
    if (isNative) {
      saveKeyToEnvFile(envPath, "HARNESS_PROVIDER", presetId);
    } else {
      saveKeyToEnvFile(envPath, "HARNESS_BASE_URL", baseURL);
      saveKeyToEnvFile(envPath, "HARNESS_MODEL", model);
      saveKeyToEnvFile(envPath, "HARNESS_API_KEY", apiKey);
    }
    output.write(pc.green(`  ✔ 已写入 ${envPath}\n\n`));
  } else {
    const userCfg = loadUserConfig();
    const keys = { ...(userCfg.keys ?? {}), [preset.keyEnv]: apiKey };
    if (isNative) {
      saveUserConfig({
        ...userCfg,
        defaultProvider: presetId,
        defaultModel: model,
        defaultProfile: undefined,
        keys,
      });
    } else {
      const profileName = presetId === "custom" ? model : presetId;
      upsertUserProfile({
        name: profileName,
        model,
        baseURL,
        apiKey,
        apiKeyEnv: preset.keyEnv,
        contextWindow: preset.contextWindow,
        thinking: false,
      });
      const latest = loadUserConfig();
      saveUserConfig({
        ...latest,
        defaultProfile: profileName,
        keys,
      });
    }
    output.write(pc.green(`  ✔ 已保存到 ${userConfigPath()}\n\n`));
  }

  return {
    ...cfg,
    provider: isNative ? (presetId as Provider) : cfg.provider,
    baseURL,
    model,
    apiKey,
    contextWindow: preset.contextWindow,
    supportsReasoningEffort: preset.supportsReasoningEffort,
    supportsWebTools: preset.supportsWebTools,
    thinking: isNative ? cfg.thinking : false,
    thinkingMode: isNative ? cfg.thinkingMode : "off",
  };
}

// ---------- Extensions (skills + MCP): shared by interactive AND headless ----------

async function initExtensions(cfg: Config, verbose: boolean): Promise<void> {
  // ADR 0048: reclaim old spill/script temps once per process start, not just
  // on the throttled in-run sweep (a short-lived `--print` run may never hit it).
  try {
    const sweep = sweepSpillDir(cfg.workspaceRoot);
    sweepDirectory(join(cfg.workspaceRoot, ".harness", "scripts"), {
      maxFiles: 50,
      maxTotalBytes: 8 * 1024 * 1024,
      maxAgeMs: 60 * 60 * 1000,
    });
    if (sweep.deleted && verbose)
      output.write(
        pc.dim(
          `  已清理 ${sweep.deleted} 个过期落盘结果（释放 ${Math.round(sweep.freedBytes / 1024)}KB）\n`,
        ),
      );
  } catch {
    /* best effort: cleanup must never block startup */
  }

  state.skills = new SkillRegistry(cfg.workspaceRoot);
  const skills = state.skills.load();
  if (skills.length && verbose)
    output.write(pc.dim(`  已加载 ${skills.length} 个 skill（/skill 查看）\n`));

  state.mcp = new McpClient(cfg);
  const mcpStatuses = await state.mcp.connectAll();
  const connected = mcpStatuses.filter((s) => s.connected).length;
  if (connected && verbose)
    output.write(
      pc.dim(
        `  已连接 ${connected}/${mcpStatuses.length} 个 MCP server（/mcp 查看）\n`,
      ),
    );
  // Failures must not be silent even in headless: they usually mean a bad
  // mcp.json or a missing command, which the user needs to see.
  for (const s of mcpStatuses) {
    if (!s.connected && s.error)
      process.stderr.write(`! MCP server "${s.name}" 连接失败: ${s.error}\n`);
  }

  process.on("exit", () => state.mcp?.disconnect());
}

// ---------- Interactive ----------

async function interactive(cfg: Config, session: Session): Promise<void> {
  state.cfg = cfg;
  state.session = session;

  await initExtensions(cfg, true);

  printBanner(cfg, session);

  // ADR 0023: a real terminal gets the in-place painter. The painter owns the
  // composer line, so readline writes its echo to a detached sink — its cursor
  // math can never fight ours (that fight drifted frames into scrollback and
  // made scrolling up replay old chat).
  state.ttyMode =
    ((input as unknown as { isTTY?: boolean }).isTTY === true &&
      (output as unknown as { isTTY?: boolean }).isTTY === true) ||
    // Testing hook: exercise the TTY painter end-to-end over pipes.
    process.env.HARNESS_TTY === "1";

  // ADR 0042: capture the real pre-readline raw state. readline's constructor
  // turns raw mode on, so reading input.isRaw afterwards would record `true`
  // and restore() would leave the terminal broken after exit.
  const rawBeforeReadline = input.isRaw === true;
  let rl: RLInterface;
  if (state.ttyMode) {
    const sink = new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    Object.assign(sink, {
      columns: TERM_COLS(),
      rows: process.stdout.rows ?? 24,
      isTTY: true,
    });
    rl = createInterface({
      input,
      output: sink as unknown as NodeJS.WritableStream,
      terminal: true,
      prompt: pc.cyan("❯ "),
    });
  } else {
    rl = createInterface({ input, output, prompt: pc.cyan("❯ ") });
    rl.prompt();
  }
  state.rl = rl;
  emitKeypressEvents(input, rl);

  // ADR 0018 §4: any exit path restores cursor + raw mode. Signals stay with
  // handleSigint (interrupt first, double-press to exit).
  installTerminalGuards(input, output, {
    handleSignals: false,
    bracketedPaste: state.ttyMode,
    wasRaw: rawBeforeReadline,
  });
  process.on("SIGTERM", () => process.exit(130));
  // Node's default for a stray promise rejection is a hard crash with no TUI
  // explanation — exactly the "长任务运行到一半就没下文" failure. Show it and
  // keep the session alive.
  process.on("unhandledRejection", (err) => {
    const msg = err instanceof Error ? err.message : String(err);
    state.renderer?.view.appendAnswer(`\n[unhandled rejection] ${msg}`);
    state.renderer?.paint();
  });

  let multilineBuf = "";
  let inBracketedPaste = false;
  let bracketedLines: string[] = [];
  let burstLines: string[] = [];
  let burstTimer: NodeJS.Timeout | null = null;
  let queueEpoch = 0;

  let compSelected = 0;
  let compNavigated = false;
  let compDismissedLine: string | null = null;
  let lastCompLine = "";
  let handledByTtyWrite = false;

  const resetCompletions = () => {
    compSelected = 0;
    compNavigated = false;
    compDismissedLine = null;
    lastCompLine = "";
    if (state.renderer) state.renderer.view.completion = null;
  };

  const syncCompletions = () => {
    const renderer = state.renderer;
    if (!state.ttyMode || !renderer) return;
    const curLine = (rl as unknown as { line?: string }).line ?? "";
    if (curLine !== lastCompLine) {
      lastCompLine = curLine;
      compSelected = 0;
      compNavigated = false;
      if (compDismissedLine !== null && compDismissedLine !== curLine) {
        compDismissedLine = null;
      }
    }
    if (
      multilineBuf !== "" ||
      state.pendingConfirm ||
      state.inPaste ||
      compDismissedLine === curLine
    ) {
      renderer.view.completion = null;
      return;
    }
    const matches = matchSlashCommands(curLine);
    if (!matches.length) {
      compSelected = 0;
      compNavigated = false;
      renderer.view.completion = null;
      return;
    }
    compSelected = Math.max(0, Math.min(compSelected, matches.length - 1));
    const win = windowCompletions(matches, compSelected, 8);
    const pos = `${compSelected + 1}/${matches.length}`;
    renderer.view.completion = {
      items: win.visible.map((m) => ({ label: m.usage, hint: m.hint })),
      selected: win.selectedInWindow,
      hintLine:
        MARGIN +
        T.muted(`${pos} ${G.mid} tab 补全 ${G.mid} ↑↓ 选择 ${G.mid} esc 关闭`),
    };
  };

  const applyLineEdit = (next: string) => {
    const edit = rl as unknown as { line: string; cursor: number };
    edit.line = next;
    edit.cursor = next.length;
  };

  if (state.ttyMode) {
    const rlAny = rl as unknown as {
      _ttyWrite?: (
        s: string,
        key?: { name?: string; ctrl?: boolean; shift?: boolean },
      ) => void;
    };
    if (typeof rlAny._ttyWrite === "function") {
      const origTtyWrite = rlAny._ttyWrite.bind(rl);
      rlAny._ttyWrite = (s, key) => {
        const k = key?.name;
        if (!state.pendingConfirm && !state.inPaste && multilineBuf === "") {
          const curLine = (rl as unknown as { line?: string }).line ?? "";
          const matches = matchSlashCommands(curLine);
          if (k === "tab" && matches.length > 0) {
            handledByTtyWrite = true;
            const res = resolveTabCompletion(
              curLine,
              matches,
              compSelected,
              compNavigated,
            );
            if (res) {
              applyLineEdit(res.nextLine);
              compDismissedLine = null;
              compSelected = 0;
              compNavigated = false;
              lastCompLine = res.nextLine;
              syncCompletions();
              state.renderer?.paintNow();
            }
            return;
          }
          if (
            (k === "up" || k === "down") &&
            matches.length > 0 &&
            compDismissedLine !== curLine
          ) {
            handledByTtyWrite = true;
            compNavigated = true;
            compSelected =
              k === "down"
                ? (compSelected + 1) % matches.length
                : (compSelected - 1 + matches.length) % matches.length;
            syncCompletions();
            state.renderer?.paintNow();
            return;
          }
          if (
            k === "escape" &&
            matches.length > 0 &&
            compDismissedLine !== curLine
          ) {
            handledByTtyWrite = true;
            compDismissedLine = curLine;
            syncCompletions();
            state.renderer?.paintNow();
            return;
          }
          if (
            (k === "return" || k === "enter") &&
            matches.length > 0 &&
            compNavigated &&
            compDismissedLine !== curLine
          ) {
            const picked = matches[compSelected];
            if (picked && picked.name !== curLine) {
              if (picked.hasArgs) {
                handledByTtyWrite = true;
                applyLineEdit(`${picked.name} `);
                resetCompletions();
                state.renderer?.paintNow();
                return;
              }
              applyLineEdit(picked.name);
            }
          }
        }
        return origTtyWrite(s, key);
      };
    }
  }

  const onSigint = () => handleSigint(rl);
  process.on("SIGINT", onSigint);
  // Raw-mode Ctrl+C arrives as a readline keypress, not a real signal.
  rl.on("SIGINT", onSigint);
  const onKeypress = (_s: string, key: { name?: string; ctrl?: boolean }) => {
    if (handledByTtyWrite) {
      handledByTtyWrite = false;
      return;
    }
    if (key?.name === "paste-start") {
      inBracketedPaste = true;
      state.inPaste = true;
      bracketedLines = [];
      resetCompletions();
      return;
    }
    if (key?.name === "paste-end") {
      inBracketedPaste = false;
      state.inPaste = false;
      if (bracketedLines.length > 0) {
        multilineBuf += bracketedLines.join("\n") + "\n";
        bracketedLines = [];
        const count = multilineBuf.split("\n").length - 1;
        rl.setPrompt(pc.cyan(`… [+${count}行 · Enter发送] `));
      }
      syncCompletions();
      if (state.ttyMode) state.renderer?.paint();
      return;
    }
    if (inBracketedPaste) return;
    if (key?.ctrl && key.name === "r") state.renderer?.toggleReasoning();
    syncCompletions();
    // Every keystroke repaints the composer (the painter draws rl.line).
    if (state.ttyMode) state.renderer?.paint();
  };
  input.on("keypress", onKeypress);

  if (state.ttyMode) {
    // Painter output bypasses the wrapper below (no echo loops).
    rawWrite = output.write.bind(output) as (s: string) => boolean;
    // One-shot command output flows through the painter so it lands ABOVE the
    // live region instead of over the composer line. Repaints are batched to
    // the next tick: slash commands write many small chunks synchronously.
    let partial = "";
    let repaintQueued = false;
    const schedulePaint = () => {
      if (repaintQueued) return;
      repaintQueued = true;
      setImmediate(() => {
        repaintQueued = false;
        state.renderer?.paint();
      });
    };
    (output as unknown as { write: typeof output.write }).write = ((
      chunk: unknown,
      ...rest: unknown[]
    ) => {
      const cb = rest.find((r) => typeof r === "function") as
        (() => void) | undefined;
      partial += String(chunk);
      const parts = partial.split("\n");
      partial = parts.pop() ?? "";
      if (parts.length) {
        tuiBuf.appended.push(...parts);
        schedulePaint();
      }
      cb?.();
      return true;
    }) as typeof output.write;
    // The exit guard and the close handler emit tail bytes WITHOUT a trailing
    // newline; flush whatever the wrapper buffered so the terminal-restore
    // escapes (\x1b[?25h \x1b[0m) always reach the real terminal (ADR 0023).
    process.on("exit", () => {
      if (partial) {
        rawWrite(partial);
        partial = "";
      }
    });
    // A resize re-wraps everything the terminal already holds, so the row count
    // we cached for the previous frame is stale. Without this, dragging the
    // window left the old frame smeared across the screen (ADR 0027).
    const onResize = () => state.renderer?.onResize();
    output.on?.("resize", onResize);
    process.on("exit", () => output.off?.("resize", onResize));
    // readline must not draw the composer: the painter owns that line. All the
    // existing rl.prompt() call sites become plain repaints.
    const origSetPrompt = rl.setPrompt.bind(rl);
    rl.setPrompt = (s: string) => {
      const hint = s.match(/\[\+\d+行[^\]]*\]/)?.[0];
      tuiBuf.prompt = s.includes("…")
        ? MARGIN + T.muted(hint ? `… ${hint} ` : "… ")
        : composerPrompt();
      origSetPrompt(s);
    };
    rl.prompt = () => {
      state.renderer?.paint();
    };
    tuiBuf.prompt = composerPrompt();
  }

  // The painter must work BEFORE the first run too (banner, /help, /status…):
  // a renderer exists from startup and is replaced per run by runOnce.
  new Renderer(cfg);
  if (state.ttyMode) state.renderer?.paint();

  // ADR 0029: readline does NOT await an async listener, so lines are handled
  // concurrently. With piped input (`printf '/undo\n/exit\n' | witness`) that
  // meant `/exit` closed the REPL before an awaited command had written its
  // output — /undo silently printed nothing. Queue each line behind the last.
  let lineQueue: Promise<void> = Promise.resolve();

  const dispatchLine = (textLine: string) => {
    // INTERRUPT-class input must bypass the queue: a pending HITL confirmation
    // and a mid-run steering message are both consumed WHILE runOnce is still
    // executing. Queueing them would deadlock — the queue is waiting on the very
    // run that is waiting for this line.
    if (state.pendingConfirm || state.running) {
      void handleLine(textLine).catch(() => {});
      return;
    }
    const epoch = queueEpoch;
    lineQueue = lineQueue
      .then(() => {
        if (epoch !== queueEpoch) return;
        return handleLine(textLine);
      })
      .catch(() => {});
  };

  const PASTE_BURST_MS = 35;
  const flushBurst = () => {
    if (burstTimer) {
      clearTimeout(burstTimer);
      burstTimer = null;
    }
    const lines = burstLines;
    burstLines = [];
    if (!lines.length) return;
    if (lines.length === 1) {
      dispatchLine(lines[0]!);
      return;
    }
    // Multiple lines arrived inside PASTE_BURST_MS in an interactive TTY
    // without bracketed-paste markers (e.g. legacy conhost / ConPTY burst):
    // coalesce them into one multi-line input instead of running line-by-line
    // or spamming mid-run steering.
    const rlPartial = (rl as unknown as { line?: string }).line ?? "";
    if (rlPartial) {
      multilineBuf += lines.join("\n") + "\n";
      const count = multilineBuf.split("\n").length - 1;
      rl.setPrompt(pc.cyan(`… [+${count}行 · Enter发送] `));
      state.renderer?.paint();
      return;
    }
    dispatchLine(lines.join("\n"));
  };

  state.onAbortInput = (clearOnly = false) => {
    const hadStaged =
      multilineBuf.length > 0 ||
      bracketedLines.length > 0 ||
      burstLines.length > 0 ||
      inBracketedPaste;
    if (!clearOnly) queueEpoch++;
    multilineBuf = "";
    bracketedLines = [];
    burstLines = [];
    inBracketedPaste = false;
    state.inPaste = false;
    if (burstTimer) {
      clearTimeout(burstTimer);
      burstTimer = null;
    }
    const edit = rl as unknown as { line?: string; cursor?: number };
    const hadCurrentLine = (edit.line?.length ?? 0) > 0;
    if (clearOnly && !hadStaged && !hadCurrentLine) return false;
    edit.line = "";
    edit.cursor = 0;
    resetCompletions();
    rl.setPrompt(pc.cyan("❯ "));
    return true;
  };

  let wizardPromptResolve: ((line: string) => void) | null = null;
  const askWizardLine = (promptText: string): Promise<string> => {
    output.write(promptText);
    return new Promise<string>((resolve) => {
      wizardPromptResolve = resolve;
    });
  };

  rl.on("line", (line) => {
    if (wizardPromptResolve) {
      const fn = wizardPromptResolve;
      wizardPromptResolve = null;
      fn(line);
      return;
    }
    if (process.env.DBG_LINE)
      process.stderr.write(
        `[line] q=${JSON.stringify(line)} pc=${!!state.pendingConfirm} run=${!!state.running} paste=${inBracketedPaste}` +
          "\n",
      );
    // Inside terminal bracketed paste (\x1b[200~ .. \x1b[201~): keep every
    // newline inside the paste buffer instead of submitting line by line.
    if (inBracketedPaste) {
      bracketedLines.push(line);
      return;
    }
    // HITL single-line/confirmation replies never wait for the burst window.
    if (state.pendingConfirm) {
      void handleLine(line).catch(() => {});
      return;
    }
    if (state.ttyMode) {
      burstLines.push(line);
      if (burstTimer) clearTimeout(burstTimer);
      burstTimer = setTimeout(flushBurst, PASTE_BURST_MS);
      return;
    }
    dispatchLine(line);
  });

  async function handleLine(line: string): Promise<void> {
    // A pending HITL confirmation owns stdin: hand the whole line to it
    // instead of treating the answer as a new prompt / steering message.
    const pending = state.pendingConfirm;
    if (pending) {
      state.pendingConfirm = null;
      pending.resolve(line);
      return;
    }
    // D91: a confirm resolved by a single key can leave a stray duplicate
    // keystroke; feeding it to the model as steering text derails the run
    // (real babysitting session: two extra "y" lines became inbox/splice).
    if (
      state.lastConfirmAt &&
      Date.now() - state.lastConfirmAt < 2000 &&
      /^[ynac]$/i.test(line.trim())
    ) {
      state.renderer?.paint();
      return;
    }
    if (
      !line.includes("\n") &&
      line.endsWith("\\") &&
      !line.trimStart().startsWith("/")
    ) {
      multilineBuf += line.slice(0, -1) + "\n";
      rl.setPrompt(pc.cyan("… "));
      rl.prompt();
      return;
    }
    const text = (multilineBuf + line).trim();
    multilineBuf = "";
    resetCompletions();
    rl.setPrompt(pc.cyan("❯ "));

    if (!text) {
      rl.prompt();
      return;
    }
    const isSlash = text.startsWith("/") && !text.includes("\n");
    // ADR 0017: a dropped file path or a pasted URL becomes an attachment for
    // the NEXT message instead of being sent as a prompt.
    if (!isSlash) {
      const att = detectAttachment(text);
      if (att) {
        state.pendingFiles.push({ kind: att.kind, ref: att.ref });
        const label = att.kind === "url" ? "链接" : "文件";
        output.write(
          pc.green(`  · 已附加${label}：${truncate(att.ref, 70)}`) +
            pc.dim(
              `（共 ${state.pendingFiles.length} 个，随下一条消息发送）\n`,
            ),
        );
        rl.prompt();
        return;
      }
    }

    // ADR 0023: readline writes to a sink in painter mode, so what was typed
    // must be committed to scrollback explicitly. Plain prompts are echoed by
    // the turn transcript (renderUserInput) — commands and live steering are
    // echoed here, once.
    if (state.ttyMode && (isSlash || state.running))
      tuiBuf.appended.push(...renderUserInput(text));

    if (text === "/exit" || text === "/quit") {
      rl.close();
      return;
    }
    if (text === "/help") {
      printHelp();
      rl.prompt();
      return;
    }
    if (text === "/status") {
      // ADR 0023: real API usage first; the char estimate only as a fallback.
      const tokens =
        state.renderer?.view.tokens ||
        (session ? new ContextManager(cfg).estimateTokens(session) : 0);
      const usage = state.renderer?.usageTracker?.format() ?? "n/a";
      output.write(
        pc.dim(
          `  ${cfg.provider}/${cfg.model} · ${cfg.permissionMode} · thinking=${cfg.thinking ? "on" : "off"} · fold=${cfg.foldReasoning ? cfg.thinkingMaxLines : "off"} · ${humanTokens(tokens)}/${humanTokens(cfg.contextWindow)} · ${usage} · 会话 ${session.id.slice(0, 8)}\n`,
        ),
      );
      rl.prompt();
      return;
    }
    if (
      state.running &&
      isSlash &&
      (text.startsWith("/new") ||
        text.startsWith("/session") ||
        text.startsWith("/resume") ||
        text.startsWith("/undo") ||
        text.startsWith("/retry") ||
        text.startsWith("/cleanup") ||
        text.startsWith("/model") ||
        text.startsWith("/skill"))
    ) {
      output.write(
        pc.yellow(
          "  当前有任务正在运行中，请等待完成或按 Ctrl+C 中断后再执行该命令。\n",
        ),
      );
      rl.prompt();
      return;
    }
    if (text === "/new") {
      const fresh = Session.create(cfg);
      state.session = fresh;
      session = fresh;
      state.clearSteer();
      state.sessionApprovals.clear();
      state.lastFailure = null;
      state.pendingFiles = [];
      if (state.renderer) {
        state.renderer.reset();
      }
      output.write(pc.dim(`  新会话 ${fresh.id.slice(0, 8)}\n`));
      rl.prompt();
      return;
    }
    if (text === "/cleanup") {
      const deleted = Session.cleanup(cfg, 30);
      // ADR 0048: /cleanup also reclaims spill + script temps on demand.
      const spill = sweepSpillDir(cfg.workspaceRoot);
      const scripts = sweepDirectory(
        join(cfg.workspaceRoot, ".harness", "scripts"),
        { maxFiles: 50, maxTotalBytes: 8 * 1024 * 1024, maxAgeMs: 60 * 60 * 1000 },
      );
      output.write(
        pc.dim(
          `  已清理 ${deleted} 个旧会话；${spill.deleted + scripts.deleted} 个临时文件（释放 ${Math.round((spill.freedBytes + scripts.freedBytes) / 1024)}KB）\n`,
        ),
      );
      rl.prompt();
      return;
    }
    if (
      text === "/session" ||
      text.startsWith("/session ") ||
      text === "/sessions" ||
      text.startsWith("/sessions ") ||
      text === "/resume" ||
      text.startsWith("/resume ")
    ) {
      const parts = text.split(/\s+/);
      const arg = parts.slice(1).join(" ").trim();
      if (!arg) {
        printSessionList(cfg, session.id as string);
        rl.prompt();
        return;
      }
      const res = Session.resolve(cfg, arg);
      if (res.error || !res.target) {
        output.write(pc.red(`  ${res.error}\n`));
        rl.prompt();
        return;
      }
      const target = res.target;
      if ((target.id as string) === (session.id as string)) {
        output.write(
          pc.yellow(`  当前已处于该会话 (${(target.id as string).slice(0, 8)})\n`),
        );
        rl.prompt();
        return;
      }
      try {
        const resumed = Session.resume(cfg, target.id);
        session = resumed;
        state.session = resumed;
        state.clearSteer();
        state.sessionApprovals.clear();
        state.lastFailure = null;
        state.pendingFiles = [];
        if (state.renderer) {
          state.renderer.reset();
          const count = new ContextManager(cfg).estimateTokens(resumed);
          state.renderer.view.tokens = count;
        }
        const preview = target.title || target.firstPrompt || "（无提问记录）";
        output.write(
          pc.green(`  ✔ 已切换到历史会话 ${(target.id as string).slice(0, 8)}`) +
            pc.dim(`（共 ${target.turnCount} 轮，模型 ${target.model}）\n`) +
            pc.dim(`    主题：${truncate(preview, 60)}\n`),
        );
      } catch (err: any) {
        output.write(pc.red(`  切换会话失败：${err.message}\n`));
      }
      rl.prompt();
      return;
    }

    // === Skills ===
    if (text === "/skill" || text.startsWith("/skill ")) {
      const arg = text.slice(6).trim();
      if (!arg) {
        const skills = state.skills?.list() ?? [];
        if (!skills.length) {
          output.write(pc.dim("  没有 skill。放 .md 到 .harness/skills/\n"));
        } else {
          output.write(pc.bold("\n  Skills\n"));
          for (const s of skills) {
            const active = state.activeSkills.has(s.name)
              ? pc.green(" [激活]")
              : "";
            output.write(
              `  ${pc.cyan(s.name.padEnd(20))} ${pc.dim(s.description.slice(0, 50))}${active}\n`,
            );
          }
          output.write(
            pc.dim("\n  /skill <name> 激活 · /skill <name> off 停用\n\n"),
          );
        }
        rl.prompt();
        return;
      }
      const [name, action] = arg.split(/\s+/);
      if (action === "off") {
        state.activeSkills.delete(name!);
        output.write(pc.dim(`  skill "${name}" 已停用\n`));
      } else {
        const skill = state.skills?.get(name!);
        if (!skill) {
          output.write(pc.yellow(`  未找到 skill "${name}"\n`));
        } else {
          state.activeSkills.add(name!);
          output.write(
            pc.green(
              `  skill "${name}" 已激活${skill.description ? ` — ${skill.description}` : ""}\n`,
            ),
          );
        }
      }
      rl.prompt();
      return;
    }

    // === MCP ===
    if (text === "/mcp") {
      const statuses = state.mcp?.getStatus() ?? [];
      if (!statuses.length) {
        output.write(pc.dim("  没有 MCP server。配置 .harness/mcp.json\n"));
      } else {
        output.write(pc.bold("\n  MCP Servers\n"));
        for (const s of statuses) {
          const icon = s.connected ? pc.green("●") : pc.red("○");
          output.write(
            `  ${icon} ${pc.cyan(s.name.padEnd(20))} ${s.toolCount} 工具${s.error ? pc.red(` — ${s.error}`) : ""}\n`,
          );
        }
        output.write("");
      }
      rl.prompt();
      return;
    }

    if (text === "/retry") {
      const f = state.lastFailure;
      if (!f) {
        output.write(pc.dim("  没有失败的指令可重试\n"));
        rl.prompt();
        return;
      }
      output.write(
        pc.dim(`  ~ 重试（上次 ${f.kind}）：${truncate(f.prompt, 60)}\n`),
      );
      // Keep the failure record until the retry actually succeeds, so a second
      // /retry still works if this attempt fails again.
      // NOTE: readline stays live (ADR 0009) — never rl.pause() here.
      try {
        // The prompt is already in the log from the failed attempt; reuse it
        // instead of appending a duplicate user message.
        await runOnce(cfg, session!, f.prompt, "interactive", {
          resumeLastUserTurn: true,
        });
      } finally {
        rl.prompt();
      }
      return;
    }

    if (text === "/attach") {
      if (!state.pendingFiles.length) {
        output.write(
          pc.dim(
            "  没有待发送附件。把文件拖进终端，或粘贴文件路径 / URL 即可附加。\n",
          ),
        );
      } else {
        output.write(pc.bold("\n  待发送附件\n"));
        for (const [i, p] of state.pendingFiles.entries())
          output.write(
            `  ${i + 1}. ${p.kind === "url" ? pc.cyan("链接") : pc.green("文件")} ${pc.dim(truncate(p.ref, 70))}\n`,
          );
        output.write(pc.dim("  /attach clear 清空\n\n"));
      }
      rl.prompt();
      return;
    }
    if (text === "/attach clear") {
      const n = state.pendingFiles.length;
      state.pendingFiles = [];
      output.write(pc.dim(`  已清空 ${n} 个附件\n`));
      rl.prompt();
      return;
    }

    if (text === "/undo") {
      if (!session) {
        output.write(pc.yellow("  没有活动会话\n"));
        rl.prompt();
        return;
      }
      const repo = new ShadowRepo(cfg.workspaceRoot);
      const r = await undoLastTurn(session, repo);
      if (!r.ok) {
        const msg =
          r.reason === "no-checkpoint"
            ? "  没有可回滚的检查点（本会话还没有带快照的回合）\n"
            : r.reason === "git-unavailable"
              ? "  git 不可用，无法回滚工作区\n"
              : "  工作区回滚失败，对话未改动（保持一致）\n";
        output.write(pc.yellow(msg));
      } else {
        output.write(
          pc.green(
            `  < 已撤销上一轮：对话回到检查点，工作区还原到 ${r.commit.slice(0, 8)}（${r.files} 文件）\n`,
          ),
        );
        output.write(pc.dim("  可继续输入新指令，或再按 /undo 往前撤\n"));
      }
      rl.prompt();
      return;
    }

    // === Long-term memory (ADR 0010) ===
    if (text === "/memory") {
      const sources = loadInstructionSources(cfg);
      if (!sources.length) {
        output.write(pc.dim("  当前没有生效的记忆文件。\n"));
        output.write(
          pc.dim(
            `  全局：${globalInstructionsFile()}\n  项目：${join(cfg.cwd, "AGENTS.md")}\n`,
          ),
        );
      } else {
        output.write(pc.bold("\n  生效的长期记忆\n"));
        for (const s of sources) {
          const tag =
            s.scope === "global" ? pc.yellow("全局") : pc.cyan("项目");
          if (s.skipped) {
            output.write(`  ${tag} ${s.name} ${pc.red(s.skipped)}\n`);
            continue;
          }
          output.write(
            `  ${tag} ${s.name}  ${pc.dim(s.path)}  ${pc.dim(`${s.text.length} 字`)}\n`,
          );
          for (const l of s.text.split("\n").slice(0, 12))
            output.write(pc.dim(`    ${l}\n`));
          if (s.text.split("\n").length > 12)
            output.write(pc.dim("    …（/memory 仅显示前 12 行）\n"));
        }
        output.write(
          pc.dim(
            "\n  优先级：项目级覆盖全局级；修改后用 /new 开新会话生效。\n",
          ),
        );
      }
      rl.prompt();
      return;
    }

    if (text === "/remember" || text.startsWith("/remember ")) {
      const raw = text.slice(9).trim();
      if (!raw) {
        output.write(
          pc.dim(
            "  用法：/remember g <文本> 写全局；/remember p <文本> 写项目 AGENTS.md\n" +
              "  例：/remember g 始终用 pnpm，不要用 npm\n",
          ),
        );
        rl.prompt();
        return;
      }
      const scopeFlag = raw[0]!;
      const scope: "global" | "project" =
        scopeFlag === "g" || scopeFlag === "p"
          ? scopeFlag === "g"
            ? "global"
            : "project"
          : "project";
      const body =
        scopeFlag === "g" || scopeFlag === "p" ? raw.slice(1).trim() : raw;
      if (!body) {
        output.write(pc.yellow("  记忆内容不能为空\n"));
        rl.prompt();
        return;
      }
      const file =
        scope === "global"
          ? globalInstructionsFile()
          : join(cfg.cwd, "AGENTS.md");
      // Writes are human-gated (ADR 0010 / D33): show a preview, then ask.
      output.write(
        pc.bold(`\n  提议写入${scope === "global" ? "全局" : "项目"}记忆：\n`) +
          pc.dim(`  文件：${file}\n`) +
          pc.cyan(`  + ${body}\n`),
      );
      const answer = await new Promise<string>((resolve) => {
        rl.question(pc.bold(pc.yellow("  确认写入？[y/n] ")), resolve);
      });
      const a = answer.trim().toLowerCase();
      if (a !== "y" && a !== "yes") {
        output.write(pc.dim("  已取消，未写入。\n"));
        rl.prompt();
        return;
      }
      try {
        mkdirSync(dirname(file), { recursive: true });
        const existing = existsSync(file)
          ? readFileSync(file, "utf8").trimEnd()
          : "";
        const next = existing ? `${existing}\n- ${body}` : `- ${body}`;
        writeFileSync(file, next + "\n", "utf8");
        output.write(pc.green(`  已写入 ${file}\n`));
        output.write(pc.dim("  开新会话（/new）后生效。\n"));
      } catch (e) {
        output.write(pc.red(`  写入失败：${(e as Error).message}\n`));
      }
      rl.prompt();
      return;
    }

    // ADR 0021: live control over the reasoning auto-fold threshold.
    if (text === "/fold" || text.startsWith("/fold ")) {
      const arg = text.slice(5).trim().toLowerCase();
      if (arg === "") {
        output.write(
          pc.dim(
            `  思考链自动折叠：${cfg.foldReasoning ? `${cfg.thinkingMaxLines} 行` : "关闭"}（/fold <n> 设置，/fold off 关闭）\n`,
          ),
        );
      } else if (arg === "off" || arg === "0") {
        cfg.foldReasoning = false;
        state.renderer?.setThinkingMaxLines(0);
        output.write(pc.dim("  思考链自动折叠已关闭\n"));
      } else if (/^\d+$/.test(arg)) {
        const n = Math.min(Number(arg), 200);
        cfg.thinkingMaxLines = n;
        cfg.foldReasoning = n > 0;
        state.renderer?.setThinkingMaxLines(n);
        output.write(
          pc.dim(`  思考链超过 ${n} 行自动折叠（Ctrl+R 展开全文）\n`),
        );
      } else {
        output.write(
          pc.yellow("  用法：/fold [n|off]（n 为 0..200 的整数）\n"),
        );
      }
      rl.prompt();
      return;
    }

    // ADR 0022: dynamic model discovery from GET /models on the current key.
    if (text === "/models") {
      output.write(pc.dim("  · 正在查询可用模型…\n"));
      const ids = await fetchModels(cfg.baseURL, cfg.apiKey);
      state.discoveredModels = ids.map((id) => ({
        id,
        provider: cfg.provider,
      }));
      if (!ids.length)
        output.write(
          pc.yellow(
            "  ! 服务端未返回模型列表（离线 / 不支持 / 鉴权失败）；仍可用 /model <id> 手动指定\n",
          ),
        );
      else printModelList(cfg, state.discoveredModels);
      rl.prompt();
      return;
    }

    if (text === "/config" || text === "/setup") {
      if (state.running) {
        output.write(pc.yellow("  当前有任务正在运行中，请等待完成或按 Ctrl+C 中断后再配置。\n"));
        rl.prompt();
        return;
      }
      const updated = await runOnboardingWizard(cfg, askWizardLine);
      Object.assign(cfg, updated);
      state.adapter = null;
      if (state.renderer) {
        state.renderer.view.model = cfg.model;
        state.renderer.view.provider = cfg.provider;
        state.renderer.view.contextWindow = cfg.contextWindow;
      }
      rl.prompt();
      return;
    }

    if (text === "/compact" || text.startsWith("/compact ")) {
      if (state.running) {
        output.write(pc.yellow("  当前有任务正在运行中，请等待完成后再压缩。\n"));
        rl.prompt();
        return;
      }
      if (!session) {
        output.write(pc.yellow("  没有活动会话\n"));
        rl.prompt();
        return;
      }
      const focus = text.slice(8).trim() || undefined;
      output.write(pc.dim("  · 正在压缩早期对话为结构化摘要…\n"));
      const cm = new ContextManager(cfg);
      const adapter =
        state.adapter ?? new DeepSeekAdapter(cfg, { sessionId: session.id });
      state.adapter = adapter;
      const ac = new AbortController();
      const masked = await cm.compactWithLLM(session, adapter, ac.signal, focus);
      if (!masked.length) {
        output.write(pc.dim("  历史较短，暂不需要压缩。\n"));
      } else {
        const after = cm.estimateTokens(session);
        if (state.renderer) state.renderer.view.tokens = after;
        output.write(
          pc.green(`  ✔ 已完成上下文压缩（当前估算 ${humanTokens(after)} tokens）\n`),
        );
      }
      rl.prompt();
      return;
    }

    if (text === "/model" || text.startsWith("/model ")) {
      const arg = text.slice(6).trim();
      if (!arg) {
        printModelList(cfg, state.discoveredModels);
        rl.prompt();
        return;
      }
      if (arg.startsWith("add ")) {
        const parts = arg.slice(4).trim().split(/\s+/);
        if (parts.length < 3) {
          output.write(
            pc.yellow(
              "  用法：/model add <别名> <baseURL> <modelId> [apiKey]\n" +
                "  例：/model add gpt4o https://api.openai.com/v1 gpt-4o sk-...\n",
            ),
          );
          rl.prompt();
          return;
        }
        const [alias, baseURL, modelId, inlineKey] = parts as [
          string,
          string,
          string,
          string | undefined,
        ];
        if (!validModelId(modelId)) {
          output.write(pc.yellow(`  无效的模型 ID「${modelId}」\n`));
          rl.prompt();
          return;
        }
        let safeBaseURL: string;
        try {
          safeBaseURL = assertSafeBaseURL(baseURL.replace(/\/+$/, ""));
        } catch (e) {
          output.write(pc.yellow(`  ${(e as Error).message}\n`));
          rl.prompt();
          return;
        }
        const profile = {
          name: alias,
          baseURL: safeBaseURL,
          model: modelId,
          ...(inlineKey ? { apiKey: inlineKey } : {}),
          thinking: false,
        };
        upsertUserProfile(profile);
        const applied = applyProfile(cfg, profile);
        Object.assign(cfg, applied);
        state.adapter = null;
        if (state.renderer) {
          state.renderer.view.model = cfg.model;
          state.renderer.view.provider = cfg.provider;
          state.renderer.view.contextWindow = cfg.contextWindow;
        }
        output.write(
          pc.green(`  ✔ 已保存并切换到自定义模型 ${alias}（${modelId} @ ${profile.baseURL}）\n`),
        );
        output.write(
          pc.dim("  ⚠ 自定义端点的 API Key 不会继承当前 provider；请用 /config 或 apiKeyEnv 单独配置。\n"),
        );
        rl.prompt();
        return;
      }
      if (arg.startsWith("rm ")) {
        const alias = arg.slice(3).trim();
        if (!alias) {
          output.write(pc.yellow("  用法：/model rm <别名>\n"));
        } else if (removeUserProfile(alias)) {
          output.write(pc.green(`  ✔ 已删除自定义模型配置「${alias}」\n`));
        } else {
          output.write(pc.yellow(`  未找到自定义模型配置「${alias}」\n`));
        }
        rl.prompt();
        return;
      }
      const customProfile = getUserProfile(arg);
      if (customProfile) {
        const applied = applyProfile(cfg, customProfile);
        if (!applied.apiKey) {
          output.write(
            pc.red(
              `  自定义配置「${customProfile.name}」缺少 API Key，请运行 /config 或 /model add 重新设置\n`,
            ),
          );
          rl.prompt();
          return;
        }
        Object.assign(cfg, applied);
        state.adapter = null;
        if (state.renderer) {
          state.renderer.view.model = cfg.model;
          state.renderer.view.provider = cfg.provider;
          state.renderer.view.contextWindow = cfg.contextWindow;
        }
        output.write(
          pc.green(
            `  已切换到自定义配置 ${customProfile.name}（${cfg.model} @ ${cfg.baseURL}）\n`,
          ),
        );
        rl.prompt();
        return;
      }
      const { provider: next, model } = resolveModel(arg, cfg.provider);
      if (!validModelId(model)) {
        output.write(pc.yellow(`  无效的模型 ID「${arg}」\n`));
        rl.prompt();
        return;
      }
      if (next === cfg.provider && model === cfg.model) {
        output.write(pc.dim(`  已经在用 ${cfg.provider}/${cfg.model}\n`));
        rl.prompt();
        return;
      }
      // Same provider + same key: only the model id changes. Cross-provider:
      // switchProvider re-derives endpoint/key/capabilities from the preset.
      const switched = switchProvider(cfg, next, model);
      if (!switched.apiKey) {
        // ADR 0040: keys are never carried across providers, so a provider
        // without its own key cannot authenticate. Switch anyway (the model /
        // endpoint choice is still meaningful) but say loudly what's missing —
        // blocking the switch left users stuck with no way to pre-configure.
        output.write(
          pc.yellow(
            `  ! 缺少 ${PROVIDERS[next].keyEnv}，已切换但暂时无法发送请求；请运行 /config 配置\n`,
          ),
        );
      }
      Object.assign(cfg, switched);
      state.adapter = null;
      if (state.renderer) {
        state.renderer.view.model = cfg.model;
        state.renderer.view.provider = cfg.provider;
        state.renderer.view.contextWindow = cfg.contextWindow;
      }
      output.write(
        pc.green(
          `  已切换到 ${cfg.provider}/${cfg.model}（${PROVIDERS[next].keyEnv} · ${buildTools(cfg).length} 工具）\n`,
        ),
      );
      rl.prompt();
      return;
    }

    if (text === "/think" || text.startsWith("/think ")) {
      const arg = text.slice(6).trim().toLowerCase();
      if (arg === "on" || arg === "off" || arg === "auto") {
        const nextTurnNote = state.running
          ? pc.dim("（将在下一轮生效）")
          : "";
        if (arg === "auto") {
          cfg.thinking = true;
          cfg.thinkingMode = "auto";
          output.write(
            pc.dim(
              "  thinking 已设为 auto（首步思考，工具执行快行，遇错恢复）",
            ) +
              nextTurnNote +
              "\n",
          );
        } else {
          cfg.thinking = arg === "on";
          cfg.thinkingMode = arg as "on" | "off";
          output.write(
            pc.dim(`  thinking 已${cfg.thinking ? "开启" : "关闭"}`) +
              nextTurnNote +
              "\n",
          );
        }
      } else if (arg === "") {
        const modeDesc =
          cfg.thinkingMode === "auto"
            ? "auto (自适应)"
            : cfg.thinking
              ? "开启"
              : "关闭";
        output.write(
          pc.dim(`  thinking：${modeDesc}（/think on|off|auto）\n`),
        );
      } else output.write(pc.yellow("  用法：/think [on|off|auto]\n"));
      rl.prompt();
      return;
    }

    if (
      text === "/sandbox" ||
      text.startsWith("/sandbox ") ||
      text === "/full-access" ||
      text === "/yolo"
    ) {
      const applyPermissionMode = (next: Config["permissionMode"]) => {
        cfg.permissionMode = next;
        state.autoApproveAll = next === "danger-full-access";
        // ADR 0047: tightening permissions must invalidate remembered [a]
        // approvals, otherwise a prior "always" still auto-runs in read-only.
        if (next === "read-only") state.sessionApprovals.clear();
        state.renderer?.setPermissionMode(next);
        const desc =
          next === "danger-full-access"
            ? "已关闭沙箱，切换为完全权限模式（danger-full-access：全部操作自动通过）"
            : next === "read-only"
              ? "已切换为只读沙箱模式（read-only：禁止修改文件）"
              : "已开启工作区沙箱模式（workspace-write：工作区内可写，敏感操作需确认）";
        output.write(pc.dim(`  ${desc}\n`));
      };

      if (text === "/full-access" || text === "/yolo") {
        applyPermissionMode("danger-full-access");
      } else {
        const arg = text.slice(8).trim().toLowerCase();
        if (arg === "") {
          const next: Config["permissionMode"] =
            cfg.permissionMode === "danger-full-access"
              ? "workspace-write"
              : "danger-full-access";
          applyPermissionMode(next);
        } else if (
          arg === "on" ||
          arg === "workspace" ||
          arg === "workspace-write"
        ) {
          applyPermissionMode("workspace-write");
        } else if (
          arg === "off" ||
          arg === "full" ||
          arg === "danger-full-access"
        ) {
          applyPermissionMode("danger-full-access");
        } else if (arg === "ro" || arg === "read" || arg === "read-only") {
          applyPermissionMode("read-only");
        } else {
          output.write(
            pc.yellow(
              "  用法：/sandbox [on|off|ro]（不带参数则在沙箱/完全权限间切换，或用 /full-access）\n",
            ),
          );
        }
      }
      rl.prompt();
      return;
    }

    if (text.startsWith("/") && !text.includes("\n")) {
      output.write(pc.yellow(`  未知命令 ${text}（/help 查看）\n`));
      rl.prompt();
      return;
    }

    if (state.running) {
      // P2 live steering: a run is active. Free-text lines are steers (injected
      // at the next step boundary), not slash commands that fight the loop.
      // We still honor the interrupter to avoid deadlock.
      state.pushSteer(text);
      output.write(pc.dim(`  ! 已注入矫正：${truncate(text, 60)}\n`));
      rl.prompt();
      return;
    }

    // P2 live steering (ADR 0009): do NOT pause readline while running. A paused
    // readline stops consuming stdin, so the 'line' event never fires until the
    // run finishes — which silently turns every "interjection" into a brand new
    // prompt after the fact. Keeping it live is what makes `state.running` +
    // pushSteer() below actually reachable mid-run.
    try {
      await runOnce(cfg, session, text, "interactive");
    } finally {
      state.running = null;
      rl.prompt();
    }
  }

  rl.on("close", () => {
    flushBurst();
    state.onAbortInput = null;
    process.removeListener("SIGINT", onSigint);
    input.removeListener("keypress", onKeypress);
    // ADR 0029: let any in-flight line finish writing before exiting, otherwise
    // an awaited command's output is lost when the script also contains /exit.
    void lineQueue.then(() => {
      output.write("\n");
      process.exit(0);
    });
  });
}

// ---------- CLI ----------

const program = new Command();
program
  .name("witness-harness")
  .description("witness harness — 我自己的 agent harness")
  .version("0.2.0")
  .argument("[prompt]", "一次性任务（不进入交互模式）")
  .option("-j, --json", "输出 JSONL 事件流（headless）")
  .option("-p, --print", "一次性纯文本输出")
  .option("-r, --resume <id>", "恢复指定会话")
  .option("-s, --sessions", "列出历史会话")
  .option("--mode <mode>", "权限模式")
  .option(
    "--provider <name>",
    "模型供应商：longcat（默认）| deepseek | opencode-go | openai | openrouter | siliconflow | ollama",
  )
  .option("--model <id>", "指定模型 ID（同一 key 下全系列可选；ADR 0022）")
  .option("--cwd <path>", "本次工作目录（覆盖默认 workplace）")
  .option("--no-thinking", "关闭 thinking 模式")
  .option("--effort <level>", "reasoning effort：low | high | max")
  .option(
    "--thinking-max-lines <n>",
    "思考链超过 N 行自动折叠（默认 6，0 关闭；ADR 0021）",
  )
  .action(
    async (
      promptArg: string | undefined,
      opts: {
        json?: boolean;
        print?: boolean;
        resume?: string;
        sessions?: boolean;
        mode?: string;
        provider?: string;
        model?: string;
        cwd?: string;
        thinking?: boolean;
        effort?: string;
        thinkingMaxLines?: string;
      },
    ) => {
      try {
        if (opts.json && opts.print)
          throw new Error("--json 与 --print 不能同时使用");
        const overrides: Partial<Config> = {};
        if (opts.cwd) overrides.cwd = resolve(opts.cwd);
        if (opts.mode) {
          const validModes = new Set([
            "read-only",
            "workspace-write",
            "danger-full-access",
          ]);
          if (!validModes.has(opts.mode)) {
            throw new Error(
              `无效的 permissionMode「${opts.mode}」，可选：read-only | workspace-write | danger-full-access`,
            );
          }
          overrides.permissionMode = opts.mode as Config["permissionMode"];
        }
        if (opts.provider) {
          const token = opts.provider.trim().toLowerCase();
          const p =
            providerAlias(token) ??
            (token in PROVIDERS ? (token as Provider) : undefined);
          if (!p)
            throw new Error(
              `未知的 provider「${opts.provider}」，可选：deepseek | longcat | opencode-go | openai | openrouter | siliconflow | ollama`,
            );
          overrides.provider = p;
        }
        if (opts.model) {
          const { provider, model } = resolveModel(
            opts.model,
            overrides.provider ?? "longcat",
          );
          overrides.provider = provider;
          overrides.model = model;
        }
        if (opts.thinking === false) overrides.thinking = false;
        if (opts.effort)
          overrides.reasoningEffort = opts.effort as Config["reasoningEffort"];
        if (opts.thinkingMaxLines !== undefined) {
          const n = Number(opts.thinkingMaxLines);
          overrides.thinkingMaxLines =
            Number.isInteger(n) && n >= 0 && n <= 200 ? n : 6;
        }
        const cfg = loadConfig(overrides);

        // ADR 0029: build the symbol map once, before any prompt is assembled.
        // It costs one workspace scan at startup and saves the model from blind
        // grep rounds on every turn afterwards. HARNESS_SYMBOL_MAP=0 disables.
        if (process.env.HARNESS_SYMBOL_MAP !== "0") {
          try {
            const map = await buildSymbolMap(cfg.workspaceRoot);
            if (map) cfg.symbolMap = map;
          } catch {
            /* best effort: never block startup on an index */
          }
        }

        if (opts.sessions) {
          for (const s of Session.list(cfg))
            output.write(`${s.id}  ${s.createdAt}  ${s.model}  ${s.file}\n`);
          return;
        }
        const mode: Mode = opts.json
          ? "json"
          : opts.print
            ? "print"
            : "interactive";
        if (mode === "interactive" && !cfg.apiKey && input.isTTY && !opts.resume) {
          const setupRl = createInterface({ input, output });
          try {
            const updated = await runOnboardingWizard(
              cfg,
              (q) => new Promise((res) => setupRl.question(q, res)),
            );
            Object.assign(cfg, updated);
          } finally {
            setupRl.close();
          }
        }
        requireApiKey(cfg);
        const session = opts.resume
          ? Session.resume(cfg, opts.resume)
          : Session.create(cfg);

        if (promptArg || mode === "print" || mode === "json") {
          await initExtensions(cfg, false);
          if (!promptArg) {
            const chunks: string[] = [];
            for await (const c of input) chunks.push(c);
            const fromStdin = chunks.join("").trim();
            if (!fromStdin)
              throw new Error(
                "没有输入任务：请提供 prompt 参数，或通过 stdin 传入。",
              );
            await runOnce(cfg, session, fromStdin, mode);
          } else await runOnce(cfg, session, promptArg, mode);
          process.exit(0);
        } else await interactive(cfg, session);
      } catch (e) {
        // ADR 0047: diagnostics belong on stderr — stdout is a machine-readable
        // JSONL stream in --json mode.
        process.stderr.write(pc.red(`x ${(e as Error).message}\n`));
        process.exitCode = 1;
      }
    },
  );

// `--server`: stdio JSONL JSON-RPC server for Witness Desktop. Handled BEFORE
// commander so its stdin belongs exclusively to the protocol, not readline.
if (
  process.argv.includes("--server") &&
  !process.argv.includes("--help") &&
  !process.argv.includes("-h") &&
  !process.argv.includes("--version")
) {
  const { startServer } = await import("./server/main.js");
  await startServer();
  // Keep the process alive: startServer() only registers stdin listeners.
  // Never fall through to commander or exit here.
  await new Promise(() => {});
}

// ADR 0018: `--demo` renders the full state flow offline (no API key needed).
// Handled BEFORE commander so it never touches config/key validation.
if (
  process.argv.includes("--demo") &&
  !process.argv.includes("--help") &&
  !process.argv.includes("-h") &&
  !process.argv.includes("--version")
) {
  setColorEnabled(
    process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== "0",
  );
  await runDemo();
  process.exit(0);
}

program.parseAsync(process.argv).catch((e) => {
  process.stderr.write(pc.red(`x ${(e as Error).message}\n`));
  process.exitCode = 1;
});
