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
import { UsageTracker } from "./core/usage.js";
import { decideInterrupt } from "./core/interrupt.js";
import { buildTools } from "./tools/index.js";
import { renderMarkdown } from "./tools/markdown.js";
import { SkillRegistry } from "./core/skills.js";
import { McpClient } from "./core/mcp.js";

type Mode = "interactive" | "json" | "print";

const TERM_COLS = (): number =>
  (output as unknown as { columns?: number }).columns ?? 100;

// ---------- Headless sinks (unchanged) ----------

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
    else if (e.type === "truncated")
      process.stderr.write(`⚠ 输出被截断（finish_reason=${e.finishReason}）\n`);
  };
}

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
  return one.length > n ? one.slice(0, n) + "…" : one;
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

// ---------- Session-scoped state ----------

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
  signature(name: string, reason: string): string {
    return `${name}\0${reason}`;
  }
}
const state = new InteractiveState();

// ---------- Renderer: clean line-based, NO \\r overwrite, NO mid-stream status bar ----------

class Renderer {
  private reasoningBuf = "";
  private reasoningStarted = false;
  private responseStarted = false;
  private textBuf = "";
  private inCodeBlock = false;
  private codeBlockBuf: string[] = [];
  private toolStarts = new Map<string, number>();
  private toolCount = 0;
  private turnStart = 0;
  usageTracker: UsageTracker | undefined;

  constructor(private cfg: Config) {
    state.renderer = this;
  }

  /** Ctrl+R: show full reasoning content in a clean box. */
  toggleReasoning(): void {
    if (!this.reasoningBuf) {
      output.write(pc.dim("[本轮还没有思维链]\n"));
      return;
    }
    const w = Math.min(TERM_COLS() - 4, 72);
    output.write(
      "\n" +
        pc.dim("╭─ ") +
        pc.yellow("◈ thinking") +
        pc.dim(
          ` ${this.reasoningBuf.length} 字 ` + "─".repeat(Math.max(0, w - 20)),
        ) +
        pc.dim("╮\n"),
    );
    // Wrap text at box width
    const text = this.reasoningBuf;
    for (let i = 0; i < text.length; i += w - 4) {
      const chunk = text.slice(i, i + w - 4);
      output.write(
        pc.dim("│ ") +
          pc.dim(chunk) +
          " ".repeat(Math.max(0, w - 4 - displayWidth(chunk))) +
          pc.dim(" │\n"),
      );
    }
    output.write(pc.dim("╰" + "─".repeat(w) + "╯\n"));
  }

  /** Print a one-line status summary — only at turn boundaries. */
  private statusLine(): void {
    const win = this.cfg.contextWindow;
    const tokens = state.session
      ? new ContextManager(this.cfg).estimateTokens(state.session)
      : 0;
    const pct = Math.min(100, Math.round((tokens / win) * 100));
    const elapsed = humanDuration(Date.now() - this.turnStart);
    const bar = pct < 50 ? pc.green : pct < 80 ? pc.yellow : pc.red;
    const filled = Math.round(pct / 5);
    const barStr = bar("█".repeat(filled)) + pc.dim("░".repeat(20 - filled));
    const usage = this.usageTracker ? this.usageTracker.format() : "";
    output.write(
      pc.dim("  ") +
        pc.bold(pc.yellow(` ${this.cfg.provider} `)) +
        pc.cyan(this.cfg.model) +
        pc.dim(" │ ") +
        (pct < 80
          ? pc.bold(pc.cyan(humanTokens(tokens)))
          : pc.bold(pc.red(humanTokens(tokens)))) +
        pc.dim(`/${humanTokens(win)}`) +
        pc.dim(" │ ") +
        barStr +
        pc.dim(` ${pct}%`) +
        pc.dim(" │ ") +
        pc.green(elapsed) +
        (usage ? pc.dim(" │ ") + pc.dim(usage) : "") +
        pc.dim(" │ ") +
        (this.cfg.thinking ? pc.yellow("⚡") : pc.dim("fast")) +
        "\n",
    );
  }

  handle(e: StreamEvent): void {
    switch (e.type) {
      case "agent_start":
        this.turnStart = Date.now();
        this.toolCount = 0;
        output.write(
          pc.dim("  ── ") +
            pc.bold(pc.cyan(`${this.cfg.provider}/${this.cfg.model}`)) +
            pc.dim(" ──\n"),
        );
        break;

      case "turn_start":
        this.turnStart = Date.now();
        this.toolCount = 0;
        break;

      case "reasoning_delta":
        this.reasoningBuf += e.delta;
        if (!this.cfg.foldReasoning) {
          output.write(pc.dim(e.delta));
        } else {
          // pi-open-tui style thinking peek: rolling preview of latest thought
          if (!this.reasoningStarted) {
            this.reasoningStarted = true;
            output.write("\n");
          }
          // Show last ~40 chars as a rolling preview with spinner
          const spinChars = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
          const spin =
            spinChars[Math.floor(Date.now() / 120) % spinChars.length];
          const tail = this.reasoningBuf.slice(-40).replace(/\s+/g, " ");
          output.write(
            `\r  ${pc.yellow(spin)} ${pc.dim("think")} ${pc.dim(tail)}` +
              " ".repeat(Math.max(0, 45 - tail.length)),
          );
        }
        break;

      case "text_delta":
        // Show thinking summary before response
        if (this.reasoningStarted && !this.responseStarted) {
          const chars = this.reasoningBuf.length;
          const firstLine =
            this.reasoningBuf.split("\n")[0]?.slice(0, 60) ?? "";
          output.write(
            `\r  ${pc.green("✓")} ${pc.dim(`thought (${chars} 字)`)} ${pc.dim(firstLine + (chars > 60 ? "…" : ""))}\n`,
          );
          this.reasoningStarted = false;
          this.reasoningBuf = "";
        }
        if (!this.responseStarted) {
          this.responseStarted = true;
          output.write("\n");
        }
        this.textBuf += e.delta;
        if (this.textBuf.includes("\n")) {
          const idx = this.textBuf.lastIndexOf("\n");
          const complete = this.textBuf.slice(0, idx);
          this.textBuf = this.textBuf.slice(idx + 1);
          for (const line of complete.split("\n")) {
            output.write(renderMarkdown(line) + "\n");
          }
        }
        break;

      case "tool_start": {
        this.toolStarts.set(e.callId as string, Date.now());
        // Single compact line: ● name (short args)
        const args = truncate(e.args, 50);
        output.write(
          pc.dim("  ") +
            pc.cyan("●") +
            " " +
            pc.bold(e.name) +
            pc.dim(` ${args}`),
        );
        break;
      }

      case "tool_end": {
        const ms =
          Date.now() - (this.toolStarts.get(e.callId as string) ?? Date.now());
        this.toolStarts.delete(e.callId as string);
        // Append result to the same line (no new line)
        const mark = e.ok ? pc.green(" ✓") : pc.red(" ✗");
        const time = pc.dim(` ${(ms / 1000).toFixed(1)}s`);
        const summary = truncate(e.summary, 60);
        output.write(`${mark}${time} ${pc.dim(summary)}\n`);
        break;
      }

      case "truncated":
        output.write(
          pc.yellow(
            `\n  ⚠ 输出被截断（finish_reason=${e.finishReason}），内容可能不完整\n`,
          ),
        );
        break;

      case "approval_request":
        output.write("\n" + pc.yellow(`  ⚡ ${pc.bold(e.reason)}`) + "\n");
        break;

      case "turn_end": {
        // Clear any thinking indicator still on screen
        if (this.reasoningStarted) {
          output.write("\r" + " ".repeat(70) + "\r");
          const chars = this.reasoningBuf.length;
          if (chars > 0) {
            const firstLine =
              this.reasoningBuf.split("\n")[0]?.slice(0, 60) ?? "";
            output.write(
              pc.dim(
                `  ${pc.green("✓")} thought (${chars} 字) ${firstLine}${chars > 60 ? "…" : ""}\n`,
              ),
            );
          }
          this.reasoningStarted = false;
          this.reasoningBuf = "";
        }
        if (this.textBuf) {
          output.write(renderMarkdown(this.textBuf) + "\n");
          this.textBuf = "";
        }
        this.responseStarted = false;
        output.write("\n");
        this.statusLine();
        output.write("\n");
        break;
      }

      case "agent_end":
        if (e.reason === "aborted")
          output.write(pc.yellow("[已中断，会话已保留]\n"));
        if (e.reason === "error") output.write(pc.red("[出错，详见上方]\n"));
        if (e.reason === "budget")
          output.write(pc.yellow("[检测到重复循环，已停止]\n"));
        output.write("\n");
        break;

      case "error":
        output.write(pc.red(`\n  ✗ ${e.message}\n`));
        break;
    }
  }

  onTodos(todos: { content: string; status: string }[]): void {
    const done = todos.filter((t) => t.status === "completed").length;
    output.write(pc.dim(`  ☑ 任务清单 ${done}/${todos.length}`) + "\n");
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
    output.write(pc.dim("  · 本会话已允许该命令，自动放行\n"));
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
        pc.dim("拒绝 / ") +
        pc.dim("c") +
        pc.dim("取消] "),
      resolve,
    );
  });
  const a = answer.trim().toLowerCase();
  if (a === "y" || a === "yes") return "accept";
  if (a === "a" || a === "always" || a === "session") {
    state.sessionApprovals.add(sig);
    return "accept_session";
  }
  if (a === "c" || a === "cancel") return "cancel";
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
): Promise<void> {
  const renderer = mode === "interactive" ? new Renderer(cfg) : undefined;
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
  // Gather MCP tools and active skill prompt sections
  const mcpTools = state.mcp?.getTools() ?? [];
  const skillSections = state.skills?.formatForPrompt([...state.activeSkills])
    ? [
        `## 已激活的 Skill\n${state.skills.formatForPrompt([...state.activeSkills])}`,
      ]
    : [];

  const loop = new AgentLoop(cfg, session, mcpTools, skillSections);
  if (renderer) renderer.usageTracker = loop.usage;
  try {
    await loop.run({
      prompt,
      signal: controller.signal,
      askApproval: mode === "interactive" ? askInteractive : askJson,
      onEvent: sink,
      onTodos: (t) => renderer?.onTodos(t),
    });
  } finally {
    if (state.running === controller) state.running = null;
  }
}

// ---------- Banner ----------

function printBanner(cfg: Config, session: Session): void {
  const tools = buildTools(cfg).length;
  const w = Math.min(TERM_COLS() - 4, 78);
  const top = pc.cyan(`╭${"─".repeat(w - 2)}╮`);
  const bot = pc.cyan(`╰${"─".repeat(w - 2)}╯`);
  const row = (s: string) =>
    pc.cyan("│ ") +
    s +
    " ".repeat(Math.max(0, w - 4 - displayWidth(s))) +
    pc.cyan(" │");
  output.write(top + "\n");
  output.write(
    row(
      pc.bold(pc.cyan(" ▶ witness-harness ")) +
        pc.dim(" 我自己的 agent harness"),
    ) + "\n",
  );
  output.write(
    row(
      pc.bold(pc.cyan(" 模型  ")) +
        pc.yellow(` ${cfg.provider} `) +
        pc.cyan(` ${cfg.model}`) +
        pc.dim(` · ${tools} 工具 · `) +
        pc.yellow(cfg.permissionMode),
    ) + "\n",
  );
  output.write(
    row(pc.bold(pc.green(" 工作区 ")) + pc.dim(truncate(cfg.cwd, w - 14))) +
      "\n",
  );
  output.write(
    row(
      pc.bold(pc.blue(" 会话  ")) +
        pc.cyan(session.id.slice(0, 8)) +
        pc.dim(" · ") +
        pc.yellow("/model") +
        pc.dim(" 切模型 · ") +
        pc.yellow("/help") +
        pc.dim(" 命令"),
    ) + "\n",
  );
  output.write(bot + "\n");
  output.write(
    pc.dim("  ") +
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

// ---------- Ctrl+C policy ----------

function handleSigint(rl: RLInterface): void {
  const { decision, lastInterruptAt } = decideInterrupt({
    running: state.running !== null,
    now: Date.now(),
    lastInterruptAt: state.lastInterruptAt,
  });
  state.lastInterruptAt = lastInterruptAt;
  if (decision.action === "abort") {
    state.running?.abort();
    output.write(pc.yellow("\n^C 已中断当前运行（2 秒内再按一次退出）\n"));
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

// ---------- Help / commands ----------

function printHelp(): void {
  const rows: [string, string][] = [
    ["/model", "查看/切换模型（/model longcat | deepseek）"],
    ["/think [on|off]", "切换 thinking 模式"],
    ["/status", "显示当前状态"],
    ["/skill [name]", "查看/激活 skill"],
    ["/mcp", "查看 MCP server 状态"],
    ["/new", "新会话"],
    ["/cleanup", "清理旧会话"],
    ["/help", "显示帮助"],
    ["/exit", "退出"],
    ["Ctrl+R", "展开/收起思维链"],
    ["Ctrl+C", "中断；连按两次退出"],
    ["Ctrl+D", "退出"],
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

// ---------- Interactive loop ----------

async function interactive(cfg: Config, session: Session): Promise<void> {
  state.cfg = cfg;
  state.session = session;

  // Initialize skills and MCP
  state.skills = new SkillRegistry(cfg.workspaceRoot);
  const skills = state.skills.load();
  if (skills.length) {
    output.write(pc.dim(`  已加载 ${skills.length} 个 skill（/skill 查看）\n`));
  }

  state.mcp = new McpClient(cfg);
  const mcpStatuses = await state.mcp.connectAll();
  const connected = mcpStatuses.filter((s) => s.connected).length;
  if (connected) {
    output.write(
      pc.dim(
        `  已连接 ${connected}/${mcpStatuses.length} 个 MCP server（/mcp 查看）\n`,
      ),
    );
  }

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
    // Multi-line input: line ending with \ continues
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
    if (text === "/cleanup") {
      const deleted = Session.cleanup(cfg, 30);
      output.write(pc.dim(`  已清理 ${deleted} 个 30 天前的旧会话\n`));
      rl.prompt();
      return;
    }

    // === Skills ===
    if (text === "/skill" || text.startsWith("/skill ")) {
      const arg = text.slice(6).trim();
      if (!arg) {
        const skills = state.skills?.list() ?? [];
        if (!skills.length) {
          output.write(
            pc.dim(
              "  没有已安装的 skill。在 .harness/skills/ 或 ~/.witness-harness/skills/ 放 .md 文件即可。\n",
            ),
          );
        } else {
          output.write(pc.bold("\n  Skills\n"));
          for (const s of skills) {
            const active = state.activeSkills.has(s.name)
              ? pc.green(" [已激活]")
              : "";
            output.write(
              `  ${pc.cyan(s.name.padEnd(20))} ${pc.dim(s.description.slice(0, 50))}${active} ${pc.dim(`(${s.source})`)}\n`,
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
          output.write(
            pc.yellow(`  未找到 skill "${name}"（/skill 查看列表）\n`),
          );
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
        output.write(
          pc.dim("  没有配置 MCP server。在 .harness/mcp.json 里配置。\n"),
        );
        output.write(
          pc.dim(
            '  格式: {"servers": [{"name": "fs", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]}]}\n',
          ),
        );
      } else {
        output.write(pc.bold("\n  MCP Servers\n"));
        for (const s of statuses) {
          const icon = s.connected ? pc.green("●") : pc.red("○");
          output.write(
            `  ${icon} ${pc.cyan(s.name.padEnd(20))} ${s.toolCount} 工具${s.error ? pc.red(` — ${s.error}`) : ""}\n`,
          );
        }
        const mcpTools = state.mcp?.getTools() ?? [];
        if (mcpTools.length) {
          output.write(pc.dim(`\n  MCP 工具（${mcpTools.length} 个）:\n`));
          for (const t of mcpTools)
            output.write(
              pc.dim(`    ${t.name} — ${t.description?.slice(0, 50)}\n`),
            );
        }
        output.write("");
      }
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
    if (text === "/model" || text.startsWith("/model ")) {
      const arg = text.slice(6).trim().toLowerCase();
      if (!arg) {
        printModelList(cfg);
        rl.prompt();
        return;
      }
      if (arg !== "longcat" && arg !== "deepseek") {
        output.write(
          pc.yellow(`  未知 provider「${arg}」，可用：longcat / deepseek\n`),
        );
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
        output.write(
          pc.red(
            `  缺少 ${PROVIDERS[next].keyEnv}，无法切到 ${next}。请在 .env 填入。\n`,
          ),
        );
        rl.prompt();
        return;
      }
      Object.assign(cfg, switched);
      output.write(
        pc.green(
          `  已切换到 ${cfg.provider}/${cfg.model}（${buildTools(cfg).length} 工具），当前会话保留\n`,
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
          pc.dim(
            `  thinking 已${cfg.thinking ? "开启" : "关闭"}（下一轮生效）\n`,
          ),
        );
      } else if (arg === "") {
        output.write(
          pc.dim(
            `  thinking 当前：${cfg.thinking ? "开启" : "关闭"}（/think on|off）\n`,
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
    rl.pause();
    try {
      await runOnce(cfg, session, text, "interactive");
    } finally {
      rl.resume();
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
        thinking?: boolean;
        effort?: string;
      },
    ) => {
      try {
        const overrides: Partial<Config> = {};
        if (opts.mode)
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
