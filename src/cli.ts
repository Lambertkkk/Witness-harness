#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';
import { createInterface, emitKeypressEvents, type Interface as RLInterface } from 'node:readline';
import { stdin as input, stdout as output } from 'node:process';
import type { ApprovalDecision, CallId, Config, Provider, StreamEvent } from './core/types.js';
import { loadConfig, requireApiKey, PROVIDERS, switchProvider } from './core/config.js';
import { Session } from './core/session.js';
import { AgentLoop } from './core/loop.js';
import { ContextManager } from './core/compression.js';
import { decideInterrupt } from './core/interrupt.js';
import { buildTools } from './tools/index.js';
import { renderMarkdown } from './tools/markdown.js';

type Mode = 'interactive' | 'json' | 'print';

const TERM_COLS = (): number => (output as unknown as { columns?: number }).columns ?? 100;
const ICON = {
  read: '📄', write: '✏️ ', exec: '💻', net: '🌐', state: '☑ ',
  ok: '✓', fail: '✗', warn: '⚠', think: '◜', arrow: '▸', bar: '┊',
};

// ---------- Headless sinks (unchanged: --json / --print stay clean) ----------

function jsonSink(): (e: StreamEvent) => void {
  return (e) => output.write(JSON.stringify(e) + '\n');
}

function printSink(): (e: StreamEvent) => void {
  let open = false;
  return (e) => {
    if (e.type === 'text_delta') { output.write(e.delta); open = true; }
    else if (open && (e.type === 'turn_end' || e.type === 'agent_end')) { output.write('\n'); open = false; }
    else if (e.type === 'error') output.write(`Error: ${e.message}\n`);
    else if (e.type === 'truncated') process.stderr.write(`⚠ 输出被截断（finish_reason=${e.finishReason}），内容可能不完整\n`);
  };
}

// ---------- Status bar (ADR 0007 / Hermes-style) ----------

function humanTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function humanDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${s % 60}s`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

function colorForPct(p: number): (s: string) => string {
  if (p >= 95) return pc.bgRed;
  if (p >= 80) return pc.bgYellow;
  if (p >= 50) return pc.bgCyan;
  return pc.bgGreen;
}

class StatusBar {
  private tokens = 0;
  private startedAt = Date.now();
  private busy = false;
  private lastLine = '';

  constructor(private cfg: Config) {}

  setBusy(v: boolean): void { this.busy = v; }
  setTokens(n: number): void { this.tokens = n; }

  /** Redraw a single line in place; never during text streaming. */
  render(): void {
    const cfg = this.cfg;
    const win = cfg.contextWindow;
    const pct = Math.min(100, Math.round((this.tokens / win) * 100));
    const used = humanTokens(this.tokens);
    const total = humanTokens(win);
    const elapsed = humanDuration(Date.now() - this.startedAt);
    const narrow = TERM_COLS() < 76;

    const filled = Math.round(pct / 5);
    const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
    const paint = colorForPct(pct);
    const progress = paint(pc.bold(` ${pct}% `)) + pc.dim(' ') + paint(bar.slice(0, 20 - filled)) + pc.green(bar.slice(20 - filled));
    const model = pc.bold(pc.bgMagenta(pc.white(` ${cfg.provider} `)) + pc.bold(pc.cyan(` ${cfg.model} `)));
    const think = cfg.thinking ? pc.magenta('⚡') + pc.dim('think') : pc.dim('fast');
    const busy = this.busy ? pc.yellow('◐') + pc.dim('busy') : pc.dim('○');
    const pmode = cfg.permissionMode === 'read-only' ? pc.red(cfg.permissionMode) : cfg.permissionMode === 'danger-full-access' ? pc.bgRed(pc.white(cfg.permissionMode)) : pc.yellow(cfg.permissionMode);

    const full = [
      model,
      pc.bold(pc.cyan(used)) + pc.dim('/') + pc.dim(total),
      progress,
      pc.green(elapsed),
      pmode,
      think,
      busy,
    ].join(pc.dim('  │  '));
    const compact = [
      model,
      paint(bar.slice(0, filled) + bar.slice(20 - filled)),
      pc.dim(cfg.permissionMode),
    ].join(pc.dim('  │  '));
    const line = narrow ? compact : full;

    // Clear the previous status line then write the new one.
    const pad = Math.max(displayWidth(this.lastLine), displayWidth(line));
    const clear = '\r' + ' '.repeat(pad) + '\r';
    output.write(clear + line);
    this.lastLine = line;
  }

  clear(): void {
    if (!this.lastLine) return;
    output.write('\r' + ' '.repeat(displayWidth(this.lastLine)) + '\r');
    this.lastLine = '';
  }

  /** Move the status line above the input prompt. */
  abovePrompt(): void {
    output.write('\n');
  }
}

// ---------- Session-scoped interaction state ----------

class InteractiveState {
  readonly sessionApprovals = new Set<string>();
  running: AbortController | null = null;
  lastInterruptAt = 0;
  renderer: Renderer | null = null;
  rl: RLInterface | null = null;
  cfg: Config | null = null;
  session: Session | null = null;
  statusBar: StatusBar | null = null;

  signature(name: string, reason: string): string { return `${name}\0${reason}`; }
}

const state = new InteractiveState();

// ---------- Interactive renderer ----------

class Renderer {
  private reasoningBuf = '';
  private reasoningExpanded = false;
  private textBuf = '';
  private lineOpen = false;
  private toolStarts = new Map<string, number>();

  constructor(private cfg: Config, private status: StatusBar | null) {
    state.renderer = this;
  }

  private closeLine(): void {
    if (this.lineOpen) { output.write('\n'); this.lineOpen = false; }
  }

  /** D23: Ctrl+R toggles the most recent reasoning segment. */
  toggleReasoning(): void {
    if (!this.cfg.foldReasoning) { output.write('\r' + ' '.repeat(60) + '\r' + pc.dim('[全展开模式，无需 Ctrl+R]\n')); return; }
    if (!this.reasoningBuf) { output.write('\r' + ' '.repeat(60) + '\r' + pc.dim('[本轮还没有思维链]\n')); return; }
    this.reasoningExpanded = !this.reasoningExpanded;
    if (this.reasoningExpanded) {
      this.closeLine();
      output.write(pc.magenta(`╭─ 思维链 ${'─'.repeat(40)}\n`) + pc.dim(`${this.reasoningBuf}\n`) + pc.magenta(`╰${'─'.repeat(50)}\n`));
    } else {
      output.write('\r' + ' '.repeat(60) + '\r' + pc.magenta('▸') + pc.dim(` 思考中 (${this.reasoningBuf.length} 字) · Ctrl+R 展开`));
    }
  }

  private refresh(): void {
    if (!this.status || !state.session) return;
    this.status.setTokens(new ContextManager(this.cfg).estimateTokens(state.session));
    this.status.render();
  }

  handle(e: StreamEvent): void {
    switch (e.type) {
      case 'agent_start':
        this.status?.setBusy(true);
        this.status?.clear();
        // Visual separator + session context — system info, fully dimmed
        output.write(pc.dim('\n' + '─'.repeat(Math.min(50, TERM_COLS() - 2))) + '\n');
        output.write(pc.dim(`  ⏎ ${pc.cyan(e.sessionId.slice(0, 8))} · ${pc.yellow(this.cfg.provider)}/${pc.yellow(this.cfg.model)} · ${this.cfg.permissionMode}`) + '\n');
        this.refresh();
        break;
      case 'turn_start':
        this.reasoningExpanded = false;
        this.status?.setBusy(true);
        break;
      case 'reasoning_delta':
        this.reasoningBuf += e.delta;
        if (!this.cfg.foldReasoning || this.reasoningExpanded) {
          output.write(pc.dim(e.delta)); this.lineOpen = true;
        } else if (this.reasoningBuf.length % 40 < e.delta.length) {
          // \r overwrites the same line — NOT a new line each delta.
          output.write('\r' + ' '.repeat(60) + '\r' + pc.magenta('▸') + pc.dim(` 思考中 (${this.reasoningBuf.length} 字) · Ctrl+R 展开`));
        }
        break;
      case 'text_delta':
        if (this.reasoningBuf && this.cfg.foldReasoning) output.write('\r' + ' '.repeat(60) + '\r');
        this.reasoningBuf = ''; this.reasoningExpanded = false;
        if (!this.textBuf) output.write('\n' + pc.green('✦ ') + pc.bold(''));
        this.textBuf += e.delta;
        // Accumulate, render per-line with markdown so streaming stays responsive.
        if (this.textBuf.includes('\n')) {
          const idx = this.textBuf.lastIndexOf('\n');
          const complete = this.textBuf.slice(0, idx);
          this.textBuf = this.textBuf.slice(idx + 1);
          output.write(renderMarkdown(complete) + '\n');
        }
        break;
      case 'tool_start': {
        this.closeLine();
        this.toolStarts.set(e.callId as string, Date.now());
        this.status?.setBusy(true);
        // Tool calls: left border + dimmed args — visually distinct from text
        output.write(pc.dim('  │ ') + pc.cyan('▸') + ' ' + pc.bold(pc.cyan(e.name)) + pc.dim(' ') + pc.dim(truncate(e.args, 80)) + '\n');
        break;
      }
      case 'tool_end': {
        const ms = Date.now() - (this.toolStarts.get(e.callId as string) ?? Date.now());
        this.toolStarts.delete(e.callId as string);
        const color = e.ok ? pc.green : pc.red;
        const mark = e.ok ? '✓' : '✗';
        output.write(pc.dim('  │ ') + color(mark) + ' ' + pc.dim(`(${(ms / 1000).toFixed(1)}s)`) + ' ' + pc.dim(e.summary.slice(0, 70)) + '\n');
        this.refresh();
        break;
      }
      case 'truncated':
        this.closeLine();
        output.write(pc.yellow(`${ICON.warn} 本轮输出达到上限（finish_reason=${e.finishReason}），内容可能被截断，请检查后继续。\n`));
        break;
      case 'approval_request':
        this.closeLine();
        output.write(pc.yellow(`  ⚡ ${pc.bold(e.reason)}\n`));
        break;      case 'turn_end':
        this.closeLine();
        if (this.textBuf) {
          output.write(renderMarkdown(this.textBuf) + '\n');
          this.textBuf = '';
        }
        this.reasoningExpanded = false;
        // Clean visual break between turns
        output.write(pc.dim('') + '\n');
        this.refresh();
        break;
      case 'agent_end':
        if (e.reason === 'aborted') output.write(pc.yellow('\n[已中断，会话已保留]\n'));
        if (e.reason === 'error') output.write(pc.red('\n[出错，详见上方]\n'));
        if (e.reason === 'budget') output.write(pc.yellow('\n[检测到重复循环，已停止]\n'));
        this.status?.setBusy(false);
        output.write('\n');
        this.refresh();
        break;
      case 'error':
        this.closeLine();
        output.write(pc.red(`${ICON.fail} ${e.message}\n`));
        break;
    }
  }

  onTodos(todos: { content: string; status: string }[]): void {
    const done = todos.filter((t) => t.status === 'completed').length;
    output.write(pc.dim(`  ${ICON.state} 任务清单 ${done}/${todos.length}\n`));
  }
}

function truncate(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n) + '…' : one;
}

// ---------- Approval prompts ----------

async function askInteractive(_callId: CallId, name: string, reason: string): Promise<ApprovalDecision> {
  const rl = state.rl;
  if (!rl) return 'decline';
  const sig = state.signature(name, reason);
  if (state.sessionApprovals.has(sig)) {
    output.write(pc.dim(`  · 本会话已允许该命令，自动放行\n`));
    return 'accept_session';
  }
  const answer = await new Promise<string>((resolve) => {
    rl.question(pc.bold(`允许？ [y]允许 / [a]本会话允许该命令 / [n]拒绝 / [c]取消 (${name}): `), resolve);
  });
  const a = answer.trim().toLowerCase();
  if (a === 'y' || a === 'yes') return 'accept';
  if (a === 'a' || a === 'always' || a === 'session') { state.sessionApprovals.add(sig); return 'accept_session'; }
  if (a === 'c' || a === 'cancel') return 'cancel';
  return 'decline';
}

function askJson(): Promise<ApprovalDecision> { return Promise.resolve('decline'); }

// ---------- Runs ----------

async function runOnce(cfg: Config, session: Session, prompt: string, mode: Mode): Promise<void> {
  const status = mode === 'interactive' ? state.statusBar : null;
  const renderer = mode === 'interactive' ? new Renderer(cfg, status) : undefined;
  const sink = mode === 'json' ? jsonSink() : mode === 'print' ? printSink() : (e: StreamEvent) => renderer?.handle(e);
  const controller = new AbortController();
  if (mode === 'interactive') { state.running = controller; state.cfg = cfg; state.session = session; }
  const loop = new AgentLoop(cfg, session);
  try {
    await loop.run({
      prompt, signal: controller.signal,
      askApproval: mode === 'interactive' ? askInteractive : askJson,
      onEvent: sink,
      onTodos: (t) => renderer?.onTodos(t),
    });
  } finally {
    if (state.running === controller) state.running = null;
  }
}

// ---------- Banner + interactive loop ----------

function printBanner(cfg: Config, session: Session): void {
  const tools = buildTools(cfg).length;
  const w = Math.min(TERM_COLS() - 4, 78);
  const top = pc.cyan(`╭${'─'.repeat(w - 2)}╮`);
  const bot = pc.cyan(`╰${'─'.repeat(w - 2)}╯`);
  const row = (s: string) => pc.cyan(`│ `) + s + ' '.repeat(Math.max(0, w - 4 - displayWidth(s))) + pc.cyan(` │`);
  output.write(top + '\n');
  output.write(row(pc.bold(pc.bgMagenta(pc.white('  ✦ witness-harness '))) + pc.bold(' ') + pc.dim('我自己的 agent harness')) + '\n');
  output.write(row(pc.bold(pc.cyan(`模型  `)) + pc.bgMagenta(pc.white(` ${cfg.provider} `)) + pc.cyan(` ${cfg.model}`) + pc.dim(`  ·  ${tools} 工具  ·  `) + pc.yellow(cfg.permissionMode)) + '\n');
  output.write(row(pc.bold(pc.green(`工作区 `)) + pc.dim(truncate(cfg.cwd, w - 14))) + '\n');
  output.write(row(pc.bold(pc.blue(`会话  `)) + pc.cyan(session.id.slice(0, 8)) + pc.dim(`  ·  `) + pc.yellow('/model') + pc.dim(' 切模型  ·  ') + pc.yellow('/help') + pc.dim(' 看命令')) + '\n');
  output.write(bot + '\n');
  output.write(pc.dim('  ') + pc.yellow('/think') + pc.dim(' 切换思考  ·  ') + pc.yellow('Ctrl+R') + pc.dim(' 展开思维链  ·  ') + pc.yellow('Ctrl+C') + pc.dim(' 中断(两次退出)  ·  ') + pc.yellow('Ctrl+D') + pc.dim(' 退出\n\n'));
}

/** Terminal display width: CJK/wide chars count as 2 columns, ANSI ignored. */
function displayWidth(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 32 || (c >= 0x300 && c <= 0x36f)) continue; // control / combining
    const wide =
      (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe10 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff);
    w += wide ? 2 : 1;
  }
  return w;
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

function handleSigint(rl: RLInterface): void {
  const { decision, lastInterruptAt } = decideInterrupt({
    running: state.running !== null, now: Date.now(), lastInterruptAt: state.lastInterruptAt,
  });
  state.lastInterruptAt = lastInterruptAt;
  if (decision.action === 'abort') {
    state.running?.abort();
    output.write(pc.yellow('\n^C 已中断当前运行，会话已保留（2 秒内再按一次退出）\n'));
    return;
  }
  if (decision.action === 'exit') { output.write(pc.dim('\n再见\n')); rl.close(); return; }
  output.write(pc.dim('\n^C 当前没有运行中的任务。/exit 或 Ctrl+D 退出，2 秒内再按一次 ^C 也可退出\n'));
  rl.prompt();
}

function printHelp(): void {
  const rows = [
    ['/model', '查看/切换模型（/model longcat | deepseek）'],
    ['/think [on|off]', '切换 thinking 模式'],
    ['/status', '显示当前状态'],
    ['/new', '新会话（当前会话保留在磁盘）'],
    ['/help', '显示本帮助'],
    ['/exit', '退出'],
    ['Ctrl+R', '展开/收起思维链'],
    ['Ctrl+C', '中断当前运行；连按两次退出'],
    ['Ctrl+D', '退出'],
  ];
  output.write(pc.bold('\n可用命令\n'));
  for (const [k, v] of rows) output.write(`  ${pc.cyan(k.padEnd(18))} ${pc.dim(v)}\n`);
  output.write('\n');
}

function printModelList(cfg: Config): void {
  output.write(pc.bold('\n可用模型\n'));
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const cur = id === cfg.provider ? pc.green('  ← 当前') : '';
    output.write(`  ${pc.cyan(id.padEnd(10))} ${pc.dim(p.defaultModel.padEnd(18))} ${pc.dim(p.label)}${cur}\n`);
  }
  output.write(pc.dim('  用法：/model longcat  或  /model deepseek\n\n'));
}

async function interactive(cfg: Config, session: Session): Promise<void> {
  state.cfg = cfg; state.session = session;
  const statusBar = new StatusBar(cfg);
  state.statusBar = statusBar;
  printBanner(cfg, session);

  const rl = createInterface({ input, output, prompt: pc.cyan('❯ ') });
  state.rl = rl;
  // Ensure keypress events fire for Ctrl+R etc.
  emitKeypressEvents(input, rl);
  rl.prompt();

  const onSigint = () => handleSigint(rl);
  process.on('SIGINT', onSigint);
  const onKeypress = (_s: string, key: { name?: string; ctrl?: boolean }) => {
    if (key?.ctrl && key.name === 'r') state.renderer?.toggleReasoning();
  };
  input.on('keypress', onKeypress);

  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) { rl.prompt(); return; }
    if (text === '/exit' || text === '/quit') { rl.close(); return; }
    if (text === '/help') { printHelp(); rl.prompt(); return; }
    if (text === '/status') {
      output.write(pc.dim(`· ${cfg.provider}/${cfg.model} · ${cfg.permissionMode} · thinking=${cfg.thinking ? 'on' : 'off'} · 会话 ${session.id.slice(0, 8)}\n`));
      rl.prompt(); return;
    }
    if (text === '/new') {
      const fresh = Session.create(cfg);
      state.session = fresh; session = fresh;
      output.write(pc.dim(`· 新会话 ${fresh.id.slice(0, 8)}\n`));
      rl.prompt(); return;
    }
    if (text === '/model' || text.startsWith('/model ')) {
      const arg = text.slice(6).trim().toLowerCase();
      if (!arg) { printModelList(cfg); rl.prompt(); return; }
      if (arg !== 'longcat' && arg !== 'deepseek') {
        output.write(pc.yellow(`· 未知 provider「${arg}」，可用：longcat / deepseek\n`)); rl.prompt(); return;
      }
      const next = arg as Provider;
      if (next === cfg.provider) {
        output.write(pc.dim(`· 已经在用 ${next}\n`)); rl.prompt(); return;
      }
      const switched = switchProvider(cfg, next);
      if (!switched.apiKey) {
        const p = PROVIDERS[next];
        output.write(pc.red(`· 缺少 ${p.keyEnv}，无法切到 ${next}。请在 .env 里填入后重试。\n`));
        rl.prompt(); return;
      }
      // Mutate in place so every holder of `cfg` (StatusBar, Renderer, AgentLoop) sees it.
      Object.assign(cfg, switched);
      output.write(pc.green(`· 已切换到 ${cfg.provider}/${cfg.model}（${buildTools(cfg).length} 工具），当前会话保留\n`));
      statusBar.setTokens(new ContextManager(cfg).estimateTokens(session));
      statusBar.render();
      rl.prompt(); return;
    }
    if (text === '/think' || text.startsWith('/think ')) {
      const arg = text.slice(6).trim().toLowerCase();
      if (arg === 'on' || arg === 'off') {
        cfg.thinking = arg === 'on';
        output.write(pc.dim(`· thinking 已${cfg.thinking ? '开启' : '关闭'}（下一轮生效，仅本次进程）\n`));
      } else if (arg === '') {
        output.write(pc.dim(`· thinking 当前：${cfg.thinking ? '开启' : '关闭'}（/think on|off 切换）\n`));
      } else output.write(pc.yellow('· 用法：/think [on|off]\n'));
      rl.prompt(); return;
    }
    if (text.startsWith('/')) {
      output.write(pc.yellow(`· 未知命令 ${text}（/help 查看可用命令）\n`)); rl.prompt(); return;
    }
    rl.pause();
    try { await runOnce(cfg, session, text, 'interactive'); }
    finally { rl.resume(); rl.prompt(); }
  });

  rl.on('close', () => {
    process.removeListener('SIGINT', onSigint);
    input.removeListener('keypress', onKeypress);
    statusBar.clear();
    output.write('\n');
    process.exit(0);
  });
}

// ---------- CLI ----------

const program = new Command();
program
  .name('harness')
  .description('我自己的 agent harness')
  .version('0.1.0')
  .argument('[prompt]', '一次性任务（不进入交互模式）')
  .option('-j, --json', '输出 JSONL 事件流（headless）')
  .option('-p, --print', '一次性纯文本输出')
  .option('-r, --resume <id>', '恢复指定会话（id 或 .jsonl 路径）')
  .option('-s, --sessions', '列出历史会话')
  .option('--mode <mode>', '权限模式：read-only | workspace-write | danger-full-access')
  .option('--provider <name>', '模型供应商：longcat（默认）| deepseek')
  .option('--no-thinking', '关闭 thinking 模式')
  .option('--effort <level>', 'reasoning effort：low | high | max')
  .action(async (promptArg: string | undefined, opts: {
    json?: boolean; print?: boolean; resume?: string; sessions?: boolean;
    mode?: string; provider?: string; thinking?: boolean; effort?: string;
  }) => {
    try {
      const overrides: Partial<Config> = {};
      if (opts.mode) overrides.permissionMode = opts.mode as Config['permissionMode'];
      if (opts.provider) overrides.provider = opts.provider === 'deepseek' ? 'deepseek' : 'longcat';
      if (opts.thinking === false) overrides.thinking = false;
      if (opts.effort) overrides.reasoningEffort = opts.effort as Config['reasoningEffort'];
      const cfg = loadConfig(overrides);

      if (opts.sessions) {
        for (const s of Session.list(cfg)) output.write(`${s.id}  ${s.createdAt}  ${s.model}  ${s.file}\n`);
        return;
      }
      requireApiKey(cfg);
      const session = opts.resume ? Session.resume(cfg, opts.resume) : Session.create(cfg);
      const mode: Mode = opts.json ? 'json' : opts.print ? 'print' : 'interactive';

      if (promptArg || mode === 'print' || mode === 'json') {
        if (!promptArg) {
          const chunks: string[] = [];
          for await (const c of input) chunks.push(c);
          const fromStdin = chunks.join('').trim();
          if (!fromStdin) throw new Error('没有输入任务：请提供 prompt 参数，或通过 stdin 传入。');
          await runOnce(cfg, session, fromStdin, mode);
        } else await runOnce(cfg, session, promptArg, mode);
        process.exit(0);
      } else await interactive(cfg, session);
    } catch (e) {
      output.write(pc.red(`✗ ${(e as Error).message}\n`));
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv).catch((e) => {
  output.write(pc.red(`✗ ${(e as Error).message}\n`));
  process.exitCode = 1;
});
