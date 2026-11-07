#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';
import { createInterface, type Interface as RLInterface } from 'node:readline';
import { stdin as input, stdout as output } from 'node:process';
import type { ApprovalDecision, CallId, Config, StreamEvent } from './core/types.js';
import { loadConfig, requireApiKey } from './core/config.js';
import { Session } from './core/session.js';
import { AgentLoop } from './core/loop.js';
import { decideInterrupt } from './core/interrupt.js';

type Mode = 'interactive' | 'json' | 'print';

// ---------- JSON mode: one JSON object per line, no ANSI ----------

function jsonSink(): (e: StreamEvent) => void {
  return (e) => output.write(JSON.stringify(e) + '\n');
}

/** `--print`: plain text only — no ANSI, no chrome, no tool chatter. */
function printSink(): (e: StreamEvent) => void {
  let open = false;
  return (e) => {
    if (e.type === 'text_delta') { output.write(e.delta); open = true; }
    else if (open && (e.type === 'turn_end' || e.type === 'agent_end')) { output.write('\n'); open = false; }
    else if (e.type === 'error') output.write(`Error: ${e.message}\n`);
    else if (e.type === 'truncated') {
      // stderr only: stdout must stay clean for piping.
      process.stderr.write(`⚠ 输出被截断（finish_reason=${e.finishReason}），内容可能不完整\n`);
    }
  };
}

/** Session-scoped interaction state (ADR 0006). */
class InteractiveState {
  /** D21: command signatures approved for the rest of this process. */
  readonly sessionApprovals = new Set<string>();
  /** D22: currently running controller, if any. */
  running: AbortController | null = null;
  lastInterruptAt = 0;
  /** D23: renderer for Ctrl+R. */
  renderer: Renderer | null = null;
  /** Shared readline — approval questions MUST reuse it (they used to fight
   *  the prompt readline over the same stdin and lose input). */
  rl: RLInterface | null = null;
  cfg: Config | null = null;

  signature(name: string, reason: string): string {
    return `${name}\0${reason}`;
  }
}

const state = new InteractiveState();

// ---------- Interactive renderer ----------

class Renderer {
  private reasoningBuf = '';
  private reasoningExpanded = false;
  private textBuf = '';
  private lineOpen = false;

  constructor(private cfg: Config) {
    state.renderer = this;
  }

  private closeLine(): void {
    if (this.lineOpen) { output.write('\n'); this.lineOpen = false; }
  }

  /** D23: Ctrl+R toggles the most recent reasoning segment. */
  toggleReasoning(): void {
    if (!this.cfg.foldReasoning) {
      output.write(pc.dim('\r[当前为全展开模式，无需 Ctrl+R]   \n'));
      return;
    }
    if (!this.reasoningBuf) {
      output.write(pc.dim('\r[本轮还没有思维链]   \n'));
      return;
    }
    this.reasoningExpanded = !this.reasoningExpanded;
    if (this.reasoningExpanded) {
      this.closeLine();
      output.write(pc.dim(`── 思维链 ──\n${this.reasoningBuf}\n────────────\n`));
    } else {
      output.write(pc.dim(`\r… 思考中 (${this.reasoningBuf.length} 字) · Ctrl+R 展开   `));
    }
  }

  handle(e: StreamEvent): void {
    switch (e.type) {
      case 'agent_start':
        output.write(pc.dim(`· 会话 ${e.sessionId.slice(0, 8)} · ${this.cfg.provider}/${this.cfg.model} · ${this.cfg.permissionMode}\n`));
        break;
      case 'turn_start':
        this.reasoningExpanded = false;
        break;
      case 'reasoning_delta':
        this.reasoningBuf += e.delta;
        if (!this.cfg.foldReasoning) {
          output.write(pc.dim(e.delta));
          this.lineOpen = true;
        } else if (this.reasoningExpanded) {
          output.write(pc.dim(e.delta));
          this.lineOpen = true;
        } else if (this.reasoningBuf.length % 40 < e.delta.length) {
          output.write(pc.dim(`\r… 思考中 (${this.reasoningBuf.length} 字) · Ctrl+R 展开   `));
        }
        break;
      case 'text_delta':
        if (this.reasoningBuf && this.cfg.foldReasoning) output.write('\r' + ' '.repeat(60) + '\r');
        this.reasoningBuf = '';
        this.reasoningExpanded = false;
        this.textBuf += e.delta;
        output.write(e.delta);
        this.lineOpen = true;
        break;
      case 'tool_start':
        this.closeLine();
        output.write(pc.cyan(`▸ ${e.name} `) + pc.dim(truncate(e.args, 100)) + '\n');
        break;
      case 'tool_end':
        output.write(pc.dim(`  ${e.summary}\n`));
        break;
      case 'truncated':
        this.closeLine();
        output.write(pc.yellow(`⚠ 本轮输出达到上限（finish_reason=${e.finishReason}），内容可能被截断，请检查后继续。\n`));
        break;
      case 'approval_request':
        this.closeLine();
        output.write(pc.yellow(`⚠ 需要确认：${e.reason}\n`));
        break;
      case 'turn_end':
        this.closeLine();
        if (this.textBuf) output.write('\n');
        this.textBuf = '';
        this.reasoningBuf = '';
        this.reasoningExpanded = false;
        break;
      case 'agent_end':
        if (e.reason === 'aborted') output.write(pc.yellow('\n[已中断，会话已保留]\n'));
        if (e.reason === 'error') output.write(pc.red('\n[出错，详见上方]\n'));
        if (e.reason === 'budget') output.write(pc.yellow('\n[检测到重复循环，已停止]\n'));
        output.write('\n');
        break;
      case 'error':
        this.closeLine();
        output.write(pc.red(`✗ ${e.message}\n`));
        break;
    }
  }

  onTodos(todos: { content: string; status: string }[]): void {
    const done = todos.filter((t) => t.status === 'completed').length;
    output.write(pc.dim(`  ☑ 任务清单 ${done}/${todos.length}\n`));
  }
}

function truncate(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n) + '…' : one;
}

// ---------- Approval prompts ----------

/** Reuse the shared readline. Creating a second one on the same stdin loses input. */
async function askInteractive(callId: CallId, name: string, reason: string): Promise<ApprovalDecision> {
  const rl = state.rl;
  if (!rl) return 'decline'; // fail closed if no answerer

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
  if (a === 'a' || a === 'always' || a === 'session') {
    state.sessionApprovals.add(sig);
    return 'accept_session';
  }
  if (a === 'c' || a === 'cancel') return 'cancel';
  return 'decline';
}

function askJson(_callId: CallId, _name: string, _reason: string): Promise<ApprovalDecision> {
  // Headless is fail-closed: no answerer -> deny (ADR 0001).
  return Promise.resolve('decline');
}

// ---------- Runs ----------

async function runOnce(cfg: Config, session: Session, prompt: string, mode: Mode): Promise<void> {
  const renderer = mode === 'interactive' ? new Renderer(cfg) : undefined;
  const sink = mode === 'json' ? jsonSink() : mode === 'print' ? printSink() : (e: StreamEvent) => renderer?.handle(e);
  const controller = new AbortController();

  if (mode === 'interactive') {
    state.running = controller;
    state.cfg = cfg;
  }

  const loop = new AgentLoop(cfg, session);
  try {
    await loop.run({
      prompt,
      signal: controller.signal,
      askApproval: mode === 'interactive' ? askInteractive : askJson,
      onEvent: sink,
      onTodos: (t) => renderer?.onTodos(t),
    });
  } finally {
    if (state.running === controller) state.running = null;
  }
}

// ---------- Interactive loop ----------

function handleSigint(rl: RLInterface): void {
  const { decision, lastInterruptAt } = decideInterrupt({
    running: state.running !== null,
    now: Date.now(),
    lastInterruptAt: state.lastInterruptAt,
  });
  state.lastInterruptAt = lastInterruptAt;

  if (decision.action === 'abort') {
    state.running?.abort();
    output.write(pc.yellow('\n^C 已中断当前运行，会话已保留（2 秒内再按一次退出）\n'));
    return;
  }
  if (decision.action === 'exit') {
    output.write(pc.dim('\n再见\n'));
    rl.close();
    return;
  }
  output.write(pc.dim('\n^C 当前没有运行中的任务。/exit 或 Ctrl+D 退出，2 秒内再按一次 ^C 也可退出\n'));
  rl.prompt();
}

async function interactive(cfg: Config, session: Session): Promise<void> {
  state.cfg = cfg;
  output.write(
    pc.bold('\nllm-harness') +
    pc.dim(' — /think 切换思考 · Ctrl+R 展开思维链 · /new 新会话 · /exit 退出\n') +
    pc.dim('   Ctrl+C 中断当前运行（连按两次退出），Ctrl+D 退出\n\n') +
    pc.dim('· 会话 ') + pc.dim(session.id) + pc.dim(`　${cfg.provider}/${cfg.model}　日志 ${session.file}\n\n`),
  );
  const rl = createInterface({ input, output, prompt: pc.cyan('❯ ') });
  state.rl = rl;
  rl.prompt();

  // D22: one global handler, registered for the whole interactive lifetime.
  const onSigint = () => handleSigint(rl);
  process.on('SIGINT', onSigint);
  // D23: Ctrl+R to expand/collapse reasoning.
  const onKeypress = (_str: string, key: { name?: string; ctrl?: boolean }) => {
    if (key?.ctrl && key.name === 'r') state.renderer?.toggleReasoning();
  };
  input.on('keypress', onKeypress);

  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) { rl.prompt(); return; }
    if (text === '/exit' || text === '/quit') { rl.close(); return; }
    if (text === '/new') {
      const fresh = Session.create(cfg);
      output.write(pc.dim(`· 新会话 ${fresh.id}\n`));
      session = fresh;
      rl.prompt();
      return;
    }
    if (text === '/think' || text.startsWith('/think ')) {
      // D20: live thinking toggle, current process only.
      const arg = text.slice(6).trim().toLowerCase();
      if (arg === 'on' || arg === 'off') {
        cfg.thinking = arg === 'on';
        output.write(pc.dim(`· thinking 已${cfg.thinking ? '开启' : '关闭'}（下一轮生效，仅本次进程）\n`));
      } else if (arg === '') {
        output.write(pc.dim(`· thinking 当前：${cfg.thinking ? '开启' : '关闭'}（/think on|off 切换）\n`));
      } else {
        output.write(pc.yellow('· 用法：/think [on|off]\n'));
      }
      rl.prompt();
      return;
    }
    if (text.startsWith('/')) {
      output.write(pc.yellow(`· 未知命令 ${text}（可用：/think /new /exit）\n`));
      rl.prompt();
      return;
    }
    rl.pause();
    try { await runOnce(cfg, session, text, 'interactive'); }
    finally { rl.resume(); rl.prompt(); }
  });

  rl.on('close', () => {
    process.removeListener('SIGINT', onSigint);
    input.removeListener('keypress', onKeypress);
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
  .option('--provider <name>', '模型供应商：deepseek（默认）| longcat')
  .option('--no-thinking', '关闭 thinking 模式')
  .option('--effort <level>', 'reasoning effort：low | high | max')
  .action(async (promptArg: string | undefined, opts: {
    json?: boolean; print?: boolean; resume?: string; sessions?: boolean;
    mode?: string; provider?: string; thinking?: boolean; effort?: string;
  }) => {
    try {
      const overrides: Partial<Config> = {};
      if (opts.mode) overrides.permissionMode = opts.mode as Config['permissionMode'];
      if (opts.provider) overrides.provider = opts.provider === 'longcat' ? 'longcat' : 'deepseek';
      if (opts.thinking === false) overrides.thinking = false;
      if (opts.effort) overrides.reasoningEffort = opts.effort as Config['reasoningEffort'];
      const cfg = loadConfig(overrides);

      if (opts.sessions) {
        for (const s of Session.list(cfg)) {
          output.write(`${s.id}  ${s.createdAt}  ${s.model}  ${s.file}\n`);
        }
        return;
      }

      requireApiKey(cfg);
      const session = opts.resume ? Session.resume(cfg, opts.resume) : Session.create(cfg);
      const mode: Mode = opts.json ? 'json' : opts.print ? 'print' : 'interactive';

      if (promptArg || mode === 'print' || mode === 'json') {
        if (!promptArg) {
          // read prompt from stdin in non-interactive mode
          const chunks: string[] = [];
          for await (const c of input) chunks.push(c);
          const fromStdin = chunks.join('').trim();
          if (!fromStdin) throw new Error('没有输入任务：请提供 prompt 参数，或通过 stdin 传入。');
          await runOnce(cfg, session, fromStdin, mode);
        } else {
          await runOnce(cfg, session, promptArg, mode);
        }
        // Headless runs must terminate deterministically. The OpenAI SDK keeps
        // keep-alive sockets (undici) alive, which otherwise leaves the process
        // hanging for minutes after the answer was already printed.
        process.exit(0);
      } else {
        await interactive(cfg, session);
      }
    } catch (e) {
      output.write(pc.red(`✗ ${(e as Error).message}\n`));
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv).catch((e) => {
  output.write(pc.red(`✗ ${(e as Error).message}\n`));
  process.exitCode = 1;
});
