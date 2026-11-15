#!/usr/bin/env node
import { Command } from "commander";
import pc from "picocolors";
import {
  createInterface,
  emitKeypressEvents,
  type Interface as RLInterface,
} from "node:readline";
import { stdin as input, stdout as output } from "node:process";
import type {
  ApprovalDecision,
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
} from "./core/config.js";
import { Session } from "./core/session.js";
import { AgentLoop } from "./core/loop.js";
import { ContextManager } from "./core/compression.js";
import { decideInterrupt } from "./core/interrupt.js";
import { UsageTracker } from "./core/usage.js";
import { buildTools } from "./tools/index.js";
import { renderMarkdown } from "./tools/markdown.js";
import { SkillRegistry } from "./core/skills.js";
import { McpClient } from "./core/mcp.js";
import {
  loadInstructionSources,
  globalInstructionsFile,
} from "./core/prompt.js";
import { ShadowRepo, undoLastTurn } from "./core/checkpoint.js";
import { uploadFile, fileBlock, detectAttachment } from "./core/files.js";
import type { ContentBlock } from "./core/types.js";
import {
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
  statSync,
} from "node:fs";
import { join, dirname, resolve } from "node:path";
import { findFlushPoint } from "./tools/text.js";

type Mode = "interactive" | "json" | "print";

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

function humanDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m${s % 60}s` : `${Math.floor(m / 60)}h${m % 60}m`;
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

function displayWidth(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 32 || (c >= 0x300 && c <= 0x36f)) continue;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe10 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff);
    w += wide ? 2 : 1;
  }
  return w;
}

/**
 * ADR 0017 — recognize what the user just dropped/pasted (delegates to
 * core/files so the logic is unit-testable without booting the CLI).
 */
export { detectAttachment } from "./core/files.js";

/** Erase the current terminal line so a heartbeat can redraw in place. */ const CLEAR_LINE =
  "\r\x1b[2K";

/** Single-line, in-place status. Never writes a newline -> no log spam. */
function writeHeartbeat(text: string): void {
  output.write(CLEAR_LINE + text);
}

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
        `✗ 运行失败（${e.kind}）：${e.message}\n  → ${e.advice}\n`,
      );
    else if (e.type === "retry")
      process.stderr.write(
        `↻ 重试 ${e.attempt}/${e.maxRetries}（${(e.delayMs / 1000).toFixed(1)}s）\n`,
      );
    else if (e.type === "notice")
      process.stderr.write(`${e.level === "warn" ? "⚠" : "·"} ${e.message}\n`);
    else if (e.type === "truncated")
      process.stderr.write(`⚠ 输出被截断（finish_reason=${e.finishReason}）\n`);
  };
}

// ---------- Session state ----------

class InteractiveState {
  readonly sessionApprovals = new Set<string>();
  running: AbortController | null = null;
  lastInterruptAt = 0;
  renderer: Renderer | null = null;
  rl: RLInterface | null = null;
  cfg: Config | null = null;
  session: Session | null = null;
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
  signature(name: string, reason: string): string {
    return `${name}\0${reason}`;
  }
}
const state = new InteractiveState();

// ---------- Renderer: clean structured output ----------

class Renderer {
  private reasoningBuf = "";
  private reasoningStarted = false;
  private responseStarted = false;
  private textBuf = "";
  private toolStarts = new Map<string, number>();
  private turnStart = 0;
  private stepNum = 0;
  private heartbeatActive = false;
  private hasFailureDetail = false;
  /** Prompt of the run being rendered (for /retry bookkeeping). */
  currentPrompt = "";
  /** Sub-agent progress shown in-place; cleared when it finishes. */
  private lastSubagent: {
    objective: string;
    filesRead: number;
    steps: number;
  } | null = null;
  /** Completed sub-agent answers, expandable via Ctrl+R. */
  private subagentAnswers: { objective: string; answer: string }[] = [];
  usageTracker: UsageTracker | undefined;

  constructor(private cfg: Config) {
    state.renderer = this;
  }

  /** Clear a heartbeat before any real output, so lines never collide. */
  private clearHeartbeat(): void {
    if (!this.heartbeatActive) return;
    output.write(CLEAR_LINE);
    this.heartbeatActive = false;
  }

  /** Any substantive line must be preceded by clearing the heartbeat. */
  private line(s: string): void {
    this.clearHeartbeat();
    output.write(s);
  }

  /** Ctrl+R: expand full reasoning (and any sub-agent answers). */
  toggleReasoning(): void {
    this.clearHeartbeat();
    // Sub-agent reports are the most likely thing the user wants to re-read.
    if (this.subagentAnswers.length) {
      output.write("\n" + pc.magenta("  ◈ 子 Agent 报告") + "\n");
      for (const a of this.subagentAnswers) {
        output.write(pc.dim(`  ── ${truncate(a.objective, 60)}\n`));
        for (const l of a.answer.split("\n"))
          output.write(pc.dim(`     ${l}\n`));
        output.write("\n");
      }
      return;
    }
    if (!this.reasoningBuf) {
      output.write(pc.dim("[本轮还没有思维链]\n"));
      return;
    }
    const w = Math.min(TERM_COLS() - 4, 72);
    const inner = Math.max(8, w - 4);
    output.write(
      "\n" +
        pc.dim("╭─ ") +
        pc.yellow("◈ thinking") +
        pc.dim(
          ` ${this.reasoningBuf.length} 字 ` + "─".repeat(Math.max(0, w - 20)),
        ) +
        pc.dim("╮\n"),
    );
    const text = this.reasoningBuf;
    // Wrap by DISPLAY width, not code units: CJK chars are 2 columns, so
    // slicing at a fixed index would leave ragged right borders.
    let cur = "";
    const flush = () => {
      output.write(
        pc.dim("│ ") +
          pc.dim(cur) +
          " ".repeat(Math.max(0, inner - displayWidth(cur))) +
          pc.dim(" │\n"),
      );
      cur = "";
    };
    for (const ch of text) {
      if (ch === "\n" || displayWidth(cur + ch) > inner) {
        flush();
        if (ch === "\n") continue;
      }
      cur += ch;
    }
    if (cur) flush();
    output.write(pc.dim("╰" + "─".repeat(w) + "╯\n"));
  }

  /** Clean status line at turn boundaries. */
  private statusLine(): void {
    const win = this.cfg.contextWindow;
    const tokens = state.session
      ? new ContextManager(this.cfg).estimateTokens(state.session)
      : 0;
    const pct = Math.min(100, Math.round((tokens / win) * 100));
    const elapsed = humanDuration(Date.now() - this.turnStart);
    const usage = this.usageTracker?.format() ?? "";
    const cols = TERM_COLS();
    const bar = pct < 50 ? pc.green : pct < 80 ? pc.yellow : pc.red;
    // Degrade gracefully on narrow terminals (ADR 0007): drop optional fields
    // before the line can wrap and break the visual rhythm.
    const compact = cols < 72;
    const barWidth = compact ? 10 : 20;
    const filled = Math.round((pct / 100) * barWidth);
    const barStr =
      bar("█".repeat(filled)) + pc.dim("░".repeat(barWidth - filled));
    const parts = compact
      ? [`${this.cfg.provider}/${this.cfg.model}`, `${pct}%`, barStr, elapsed]
      : [
          `${this.cfg.provider}/${this.cfg.model}`,
          `${humanTokens(tokens)}/${humanTokens(win)}`,
          `${barStr} ${pct}%`,
          elapsed,
          ...(usage ? [usage] : []),
        ];
    output.write(
      pc.dim("  ── ") + pc.dim(parts.join("  │  ")) + pc.dim(" ──\n"),
    );
  }

  handle(e: StreamEvent): void {
    switch (e.type) {
      case "agent_start":
        this.turnStart = Date.now();
        this.stepNum = 0;
        output.write("\n");
        break;

      case "turn_start":
        this.turnStart = Date.now();
        this.stepNum = 0;
        break;

      case "reasoning_delta":
        this.reasoningBuf += e.delta;
        if (!this.cfg.foldReasoning) {
          this.clearHeartbeat();
          output.write(pc.dim(e.delta));
        } else {
          if (!this.reasoningStarted) this.reasoningStarted = true;
          const spinChars = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
          const spin =
            spinChars[Math.floor(Date.now() / 120) % spinChars.length];
          // In-place single-line redraw: no trailing spaces, no newline.
          writeHeartbeat(
            `  ${pc.yellow(spin)} ${pc.dim(`思考中… ${this.reasoningBuf.length} 字`)}`,
          );
          this.heartbeatActive = true;
        }
        break;

      case "text_delta":
        // Clear thinking indicator, show summary.
        if (this.reasoningStarted && !this.responseStarted) {
          this.clearHeartbeat();
          output.write(
            `  ${pc.yellow("◈")} ${pc.dim(`思考 ${this.reasoningBuf.length} 字`)}\n\n`,
          );
          this.reasoningStarted = false;
        }
        if (!this.responseStarted) this.responseStarted = true;
        this.textBuf += e.delta;
        // Flush at newlines OR natural breakpoints/width, so a long paragraph
        // streams progressively instead of appearing all at once at the end.
        // Budget is HALF the line so a single long CJK sentence (few punctuation
        // marks, double-width glyphs) still gets cut into quick visible pieces.
        const cols = Math.max(24, Math.floor((TERM_COLS() - 8) / 2));
        let cut: number;
        while ((cut = findFlushPoint(this.textBuf, cols)) > 0) {
          const chunk = this.textBuf.slice(0, cut);
          this.textBuf = this.textBuf.slice(cut);
          for (const ln of chunk.replace(/\n$/, "").split("\n")) {
            this.line(renderMarkdown(ln) + "\n");
          }
        }
        break;

      case "tool_start": {
        this.stepNum++;
        this.toolStarts.set(e.callId as string, Date.now());
        // Clean numbered step: "  1. tool_name(args)"
        this.line(
          `\n${pc.dim(`  ${this.stepNum}.`)} ${pc.bold(e.name)} ${pc.dim(truncate(e.args, 60))}\n`,
        );
        break;
      }

      case "tool_end": {
        const ms =
          Date.now() - (this.toolStarts.get(e.callId as string) ?? Date.now());
        this.toolStarts.delete(e.callId as string);
        const mark = e.ok ? pc.green("✓") : pc.red("✗");
        this.line(
          `     ${mark} ${pc.dim(truncate(e.summary, 70))} ${pc.dim(`(${(ms / 1000).toFixed(1)}s)`)}\n`,
        );
        break;
      }

      case "truncated":
        this.line(
          pc.yellow(
            `\n  ⚠ 输出被截断（finish_reason=${e.finishReason}），内容可能不完整\n`,
          ),
        );
        break;

      case "approval_request":
        this.line("\n" + pc.yellow(`  ⚡ ${pc.bold(e.reason)}`) + "\n");
        break;

      case "retry":
        // Backoff is silent otherwise; surface it as a single status line.
        this.line(
          pc.yellow(
            `  ↻ 请求失败${e.status ? `（HTTP ${e.status}）` : ""}，${(e.delayMs / 1000).toFixed(1)}s 后重试 ${e.attempt}/${e.maxRetries}\n`,
          ),
        );
        break;

      case "waiting": {
        const spinChars = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
        const spin = spinChars[Math.floor(Date.now() / 120) % spinChars.length];
        const label = e.phase === "tool" ? "工具执行中" : "等待模型响应";
        writeHeartbeat(
          `  ${pc.cyan(spin)} ${pc.dim(`${label}… ${(e.waitedMs / 1000).toFixed(0)}s`)}`,
        );
        this.heartbeatActive = true;
        break;
      }

      case "notice":
        this.line(
          e.level === "warn"
            ? pc.yellow(`  ⚠ ${e.message}\n`)
            : pc.dim(`  · ${e.message}\n`),
        );
        break;

      case "server_tool": {
        // ADR 0016: the model searched/read on the server. One compact line —
        // the actual results feed the model directly, not the transcript.
        const icon =
          e.action === "read_link" || e.action === "open_page" ? "📄" : "🔍";
        const label =
          e.kind === "deep_search"
            ? "深搜"
            : e.kind === "read_link"
              ? "阅读"
              : "搜索";
        this.clearHeartbeat();
        this.line(
          `     ${pc.cyan(icon)} ${pc.dim(label)} ${pc.dim(truncate(e.detail, 70))}\n`,
        );
        break;
      }

      case "subagent_progress": {
        // One line, redrawn in place (like a heartbeat) so a long exploration
        // doesn't spam the log. The final answer is printed on subagent_done.
        const spinChars = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
        const spin = spinChars[Math.floor(Date.now() / 120) % spinChars.length];
        writeHeartbeat(
          `  ${pc.magenta(spin)} ${pc.dim(
            `子 Agent 探索中… ${truncate(e.objective, 40)} · 读 ${e.filesRead} 次 / ${e.steps} 步`,
          )}`,
        );
        this.heartbeatActive = true;
        this.lastSubagent = e;
        break;
      }

      case "subagent_done": {
        this.clearHeartbeat();
        const mark = e.ok ? pc.green("✓") : pc.red("✗");
        this.line(
          `     ${mark} ${pc.magenta("explore")} ${pc.dim(
            `读 ${e.filesRead} 次 / ${e.steps} 步`,
          )}  ${pc.dim(truncate(e.objective, 50))}\n`,
        );
        // Keep the answer for Ctrl+R (expand), don't dump it by default.
        this.subagentAnswers.push({ objective: e.objective, answer: e.answer });
        this.lastSubagent = null;
        break;
      }

      case "failure":
        this.hasFailureDetail = true;
        // Remember it so the user can hit /retry instead of retyping.
        state.lastFailure = {
          prompt: this.currentPrompt,
          kind: e.kind,
          message: e.message,
          advice: e.advice,
        };
        this.line(
          pc.red(`\n  ✗ 运行失败（${e.kind}）：${truncate(e.message, 160)}\n`) +
            pc.yellow(`    → ${e.advice}\n`) +
            pc.dim(`    · 输入 /retry 用相同指令重试\n`),
        );
        break;

      case "turn_end": {
        this.clearHeartbeat();
        if (this.textBuf) {
          output.write(renderMarkdown(this.textBuf) + "\n");
          this.textBuf = "";
        }
        this.responseStarted = false;
        this.reasoningStarted = false;
        this.reasoningBuf = "";
        output.write("\n");
        this.statusLine();
        output.write("\n");
        break;
      }

      case "agent_end":
        this.clearHeartbeat();
        if (e.reason === "completed") state.lastFailure = null; // nothing to retry
        if (e.reason === "aborted")
          this.line(pc.yellow("[已中断，会话已保留]\n"));
        if (e.reason === "error" && !this.hasFailureDetail)
          this.line(pc.red("[出错，详见上方]\n"));
        if (e.reason === "budget")
          this.line(pc.yellow("[检测到重复循环，已停止]\n"));
        this.hasFailureDetail = false;
        output.write("\n");
        break;

      case "files_created":
        // Visibility only: never auto-delete user/workspace files.
        this.line(
          pc.dim(`  ⚑ 本轮新建 ${e.paths.length} 个文件（未自动清理）：\n`),
        );
        for (const p of e.paths.slice(0, 8)) this.line(pc.dim(`     · ${p}\n`));
        if (e.paths.length > 8)
          this.line(pc.dim(`     · …另有 ${e.paths.length - 8} 个\n`));
        break;

      case "error":
        this.line(pc.red(`\n  ✗ ${e.message}\n`));
        break;
    }
  }

  onTodos(todos: { content: string; status: string }[]): void {
    const done = todos.filter((t) => t.status === "completed").length;
    this.line(pc.dim(`  ☑ 任务 ${done}/${todos.length}`) + "\n");
  }
}

// ---------- Approval ----------

async function askInteractive(
  _callId: CallId,
  name: string,
  reason: string,
): Promise<ApprovalDecision> {
  const rl = state.rl;
  if (!rl) return "decline";
  const sig = state.signature(name, reason);
  if (state.sessionApprovals.has(sig)) {
    output.write(pc.dim("  · 本会话已允许，自动放行\n"));
    return "accept_session";
  }
  const answer = await new Promise<string>((resolve) => {
    rl.question(
      pc.bold(pc.yellow(`  ? ${reason} `)) +
        pc.dim("[") +
        pc.green("y") +
        pc.dim("允许 / ") +
        pc.cyan("a") +
        pc.dim("本会话允许 / ") +
        pc.red("n") +
        pc.dim("拒绝] "),
      resolve,
    );
  });
  const a = answer.trim().toLowerCase();
  if (a === "y" || a === "yes") return "accept";
  if (a === "a" || a === "always") {
    state.sessionApprovals.add(sig);
    return "accept_session";
  }
  return "decline";
}

function askJson(): Promise<ApprovalDecision> {
  return Promise.resolve("decline");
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
      output.write(pc.dim(`  ⇡ 上传中：${truncate(p.ref, 60)} …\n`));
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
            `  ✓ 已解析 ${up.filename}（${up.purpose}，${Math.round(up.bytes / 1024)}KB）\n`,
          ),
        );
      } catch (e) {
        output.write(pc.red(`  ✗ ${(e as Error).message}\n`));
      }
    }
  }

  const loop = new AgentLoop(cfg, session, mcpTools, skillSections);
  if (renderer) renderer.usageTracker = loop.usage;
  try {
    await loop.run({
      prompt: effectivePrompt,
      // ADR 0017: pending files become `file` blocks on the first user message.
      ...(attachments.length ? { attachments } : {}),
      signal: controller.signal,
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

// ---------- Banner ----------

function printBanner(cfg: Config, session: Session): void {
  const tools = buildTools(cfg).length;
  const cols = TERM_COLS();
  const w = Math.min(cols - 4, 76);
  // ADR 0007 promised a compact fallback for narrow terminals; without it the
  // fixed-width rows overflow the frame and wrap, mangling the box.
  const compact = w < 52;
  const fit = (s: string, max: number): string =>
    displayWidth(s) > max ? truncate(stripAnsi(s), max) : s;
  const top = pc.cyan(`╭${"─".repeat(Math.max(0, w - 2))}╮`);
  const bot = pc.cyan(`╰${"─".repeat(Math.max(0, w - 2))}╯`);
  const row = (s: string) => {
    const inner = Math.max(0, w - 4);
    const clipped = fit(s, inner);
    return (
      pc.cyan("│ ") +
      clipped +
      " ".repeat(Math.max(0, inner - displayWidth(clipped))) +
      pc.cyan(" │")
    );
  };
  output.write(top + "\n");
  output.write(
    row(
      compact
        ? pc.bold(pc.cyan(" ▶ witness-harness"))
        : pc.bold(pc.cyan(" ▶ witness-harness ")) +
            pc.dim(" 我自己的 agent harness"),
    ) + "\n",
  );
  output.write(
    row(
      pc.bold(pc.cyan(" 模型 ")) +
        pc.yellow(cfg.provider) +
        (compact ? "" : pc.cyan(` ${cfg.model}`)) +
        pc.dim(` · ${tools} 工具`),
    ) + "\n",
  );
  output.write(
    row(
      pc.bold(pc.green(" 工作区 ")) +
        pc.dim(truncate(cfg.cwd, Math.max(8, w - 16))),
    ) + "\n",
  );
  if (!compact) {
    output.write(
      row(
        pc.bold(pc.blue(" 会话 ")) +
          pc.cyan(session.id.slice(0, 8)) +
          pc.dim(" · ") +
          pc.yellow("/model") +
          pc.dim(" 切模型 · ") +
          pc.yellow("/help") +
          pc.dim(" 命令"),
      ) + "\n",
    );
  }
  output.write(bot + "\n");
  output.write(
    compact
      ? pc.dim("  ") +
          pc.yellow("/help") +
          pc.dim(" 命令  ·  ") +
          pc.yellow("Ctrl+C") +
          pc.dim(" 中断  ·  ") +
          pc.yellow("Ctrl+D") +
          pc.dim(" 退出\n\n")
      : pc.dim("  ") +
          pc.yellow("/think") +
          pc.dim(" 思考  ·  ") +
          pc.yellow("Ctrl+R") +
          pc.dim(" 思维链  ·  ") +
          pc.yellow("Ctrl+C") +
          pc.dim(" 中断(两次退出)  ·  ") +
          pc.yellow("Ctrl+D") +
          pc.dim(" 退出\n\n"),
  );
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
    state.running?.abort();
    output.write(pc.yellow("\n^C 已中断（2 秒内再按一次退出）\n"));
    return;
  }
  if (decision.action === "exit") {
    output.write(pc.dim("\n再见\n"));
    rl.close();
    return;
  }
  output.write(pc.dim("\n^C 没有运行中的任务。/exit 或 Ctrl+D 退出\n"));
  rl.prompt();
}

// ---------- Help ----------

function printHelp(): void {
  const rows: [string, string][] = [
    ["/model", "查看/切换模型"],
    ["/think [on|off]", "切换 thinking"],
    ["/status", "当前状态"],
    ["/skill [name]", "查看/激活 skill"],
    ["/mcp", "MCP server 状态"],
    ["/memory", "查看生效的长期记忆"],
    ["/remember [g|p] 文本", "写入记忆（需确认；g=全局 p=项目）"],
    ["/attach", "查看/清空待发送附件"],
    ["/undo", "撤销上一轮：对话与工作区一起回滚"],
    ["/retry", "重试上一次失败的指令"],
    ["/new", "新会话"],
    ["/cleanup", "清理旧会话"],
    ["/help", "显示帮助"],
    ["/exit", "退出"],
    ["Ctrl+R", "展开思维链"],
    ["Ctrl+C", "中断（两次退出）"],
    ["\\ + Enter", "多行输入"],
  ];
  output.write(pc.bold("\n  命令\n"));
  for (const [k, v] of rows)
    output.write(`  ${pc.cyan(k.padEnd(18))} ${pc.dim(v)}\n`);
  output.write("\n");
}

function printModelList(cfg: Config): void {
  output.write(pc.bold("\n  模型\n"));
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const cur = id === cfg.provider ? pc.green(" ← 当前") : "";
    output.write(
      `  ${pc.cyan(id.padEnd(10))} ${pc.dim(p.defaultModel.padEnd(18))} ${pc.dim(p.label)}${cur}\n`,
    );
  }
  output.write(pc.dim("  /model longcat | /model deepseek\n\n"));
}

// ---------- Extensions (skills + MCP): shared by interactive AND headless ----------

async function initExtensions(cfg: Config, verbose: boolean): Promise<void> {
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
      process.stderr.write(`⚠ MCP server "${s.name}" 连接失败: ${s.error}\n`);
  }

  process.on("exit", () => state.mcp?.disconnect());
}

// ---------- Interactive ----------

async function interactive(cfg: Config, session: Session): Promise<void> {
  state.cfg = cfg;
  state.session = session;

  await initExtensions(cfg, true);

  printBanner(cfg, session);

  const rl = createInterface({ input, output, prompt: pc.cyan("❯ ") });
  state.rl = rl;
  emitKeypressEvents(input, rl);
  rl.prompt();

  const onSigint = () => handleSigint(rl);
  process.on("SIGINT", onSigint);
  const onKeypress = (_s: string, key: { name?: string; ctrl?: boolean }) => {
    if (key?.ctrl && key.name === "r") state.renderer?.toggleReasoning();
  };
  input.on("keypress", onKeypress);

  let multilineBuf = "";

  rl.on("line", async (line) => {
    if (line.endsWith("\\") && !line.trimStart().startsWith("/")) {
      multilineBuf += line.slice(0, -1) + "\n";
      rl.setPrompt(pc.cyan("… "));
      rl.prompt();
      return;
    }
    const text = (multilineBuf + line).trim();
    multilineBuf = "";
    rl.setPrompt(pc.cyan("❯ "));

    if (!text) {
      rl.prompt();
      return;
    }
    // ADR 0017: a dropped file path or a pasted URL becomes an attachment for
    // the NEXT message instead of being sent as a prompt.
    if (!text.startsWith("/")) {
      const att = detectAttachment(text);
      if (att) {
        state.pendingFiles.push({ kind: att.kind, ref: att.ref });
        const label = att.kind === "url" ? "链接" : "文件";
        output.write(
          pc.green(`  📎 已附加${label}：${truncate(att.ref, 70)}`) +
            pc.dim(
              `（共 ${state.pendingFiles.length} 个，随下一条消息发送）\n`,
            ),
        );
        rl.prompt();
        return;
      }
    }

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
      const tokens = session
        ? new ContextManager(cfg).estimateTokens(session)
        : 0;
      const usage = state.renderer?.usageTracker?.format() ?? "n/a";
      output.write(
        pc.dim(
          `  ${cfg.provider}/${cfg.model} · ${cfg.permissionMode} · thinking=${cfg.thinking ? "on" : "off"} · ${humanTokens(tokens)}/${humanTokens(cfg.contextWindow)} · ${usage} · 会话 ${session.id.slice(0, 8)}\n`,
        ),
      );
      rl.prompt();
      return;
    }
    if (text === "/new") {
      const fresh = Session.create(cfg);
      state.session = fresh;
      session = fresh;
      output.write(pc.dim(`  新会话 ${fresh.id.slice(0, 8)}\n`));
      rl.prompt();
      return;
    }
    if (text === "/cleanup") {
      const deleted = Session.cleanup(cfg, 30);
      output.write(pc.dim(`  已清理 ${deleted} 个旧会话\n`));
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
        pc.dim(`  ↻ 重试（上次 ${f.kind}）：${truncate(f.prompt, 60)}\n`),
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
      const r = undoLastTurn(session, repo);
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
            `  ↩ 已撤销上一轮：对话回到检查点，工作区还原到 ${r.commit.slice(0, 8)}（${r.files} 文件）\n`,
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
      if (answer.trim().toLowerCase() !== "y") {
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

    if (text === "/model" || text.startsWith("/model ")) {
      const arg = text.slice(6).trim().toLowerCase();
      if (!arg) {
        printModelList(cfg);
        rl.prompt();
        return;
      }
      if (arg !== "longcat" && arg !== "deepseek") {
        output.write(pc.yellow(`  未知 provider「${arg}」\n`));
        rl.prompt();
        return;
      }
      const next = arg as Provider;
      if (next === cfg.provider) {
        output.write(pc.dim(`  已经在用 ${next}\n`));
        rl.prompt();
        return;
      }
      const switched = switchProvider(cfg, next);
      if (!switched.apiKey) {
        output.write(pc.red(`  缺少 ${PROVIDERS[next].keyEnv}，无法切换\n`));
        rl.prompt();
        return;
      }
      Object.assign(cfg, switched);
      output.write(
        pc.green(
          `  已切换到 ${cfg.provider}/${cfg.model}（${buildTools(cfg).length} 工具）\n`,
        ),
      );
      rl.prompt();
      return;
    }

    if (text === "/think" || text.startsWith("/think ")) {
      const arg = text.slice(6).trim().toLowerCase();
      if (arg === "on" || arg === "off") {
        cfg.thinking = arg === "on";
        output.write(
          pc.dim(`  thinking 已${cfg.thinking ? "开启" : "关闭"}\n`),
        );
      } else if (arg === "") {
        output.write(
          pc.dim(
            `  thinking：${cfg.thinking ? "开启" : "关闭"}（/think on|off）\n`,
          ),
        );
      } else output.write(pc.yellow("  用法：/think [on|off]\n"));
      rl.prompt();
      return;
    }

    if (text.startsWith("/")) {
      output.write(pc.yellow(`  未知命令 ${text}（/help 查看）\n`));
      rl.prompt();
      return;
    }

    if (state.running) {
      // P2 live steering: a run is active. Free-text lines are steers (injected
      // at the next step boundary), not slash commands that fight the loop.
      // We still honor the interrupter to avoid deadlock.
      state.pushSteer(text);
      output.write(pc.dim(`  ⚠ 已注入矫正：${truncate(text, 60)}\n`));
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
  });

  rl.on("close", () => {
    process.removeListener("SIGINT", onSigint);
    input.removeListener("keypress", onKeypress);
    output.write("\n");
    process.exit(0);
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
  .option("--provider <name>", "模型供应商：longcat（默认）| deepseek")
  .option("--cwd <path>", "本次工作目录（覆盖默认 workplace）")
  .option("--no-thinking", "关闭 thinking 模式")
  .option("--effort <level>", "reasoning effort：low | high | max")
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
        cwd?: string;
        thinking?: boolean;
        effort?: string;
      },
    ) => {
      try {
        const overrides: Partial<Config> = {};
        if (opts.cwd) overrides.cwd = resolve(opts.cwd);
        overrides.permissionMode = opts.mode as Config["permissionMode"];
        if (opts.provider)
          overrides.provider =
            opts.provider === "deepseek" ? "deepseek" : "longcat";
        if (opts.thinking === false) overrides.thinking = false;
        if (opts.effort)
          overrides.reasoningEffort = opts.effort as Config["reasoningEffort"];
        const cfg = loadConfig(overrides);

        if (opts.sessions) {
          for (const s of Session.list(cfg))
            output.write(`${s.id}  ${s.createdAt}  ${s.model}  ${s.file}\n`);
          return;
        }
        requireApiKey(cfg);
        const session = opts.resume
          ? Session.resume(cfg, opts.resume)
          : Session.create(cfg);
        const mode: Mode = opts.json
          ? "json"
          : opts.print
            ? "print"
            : "interactive";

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
        output.write(pc.red(`✗ ${(e as Error).message}\n`));
        process.exitCode = 1;
      }
    },
  );

program.parseAsync(process.argv).catch((e) => {
  output.write(pc.red(`✗ ${(e as Error).message}\n`));
  process.exitCode = 1;
});
