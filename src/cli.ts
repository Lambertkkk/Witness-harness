#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';
import { createInterface } from 'node:readline';
import { stdin as input, stdout as output } from 'node:process';
import type { ApprovalDecision, CallId, Config, StreamEvent } from './core/types.js';
import { loadConfig, requireApiKey } from './core/config.js';
import { Session } from './core/session.js';
import { AgentLoop } from './core/loop.js';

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

// ---------- Interactive renderer ----------

class Renderer {
  private reasoningBuf = '';
  private reasoningFolded = true;
  private textBuf = '';
  private todos: { content: string; status: string }[] = [];
  private lineOpen = false;

  constructor(private cfg: Config) {}

  private closeLine(): void {
    if (this.lineOpen) { output.write('\n'); this.lineOpen = false; }
  }

  handle(e: StreamEvent): void {
    switch (e.type) {
      case 'agent_start':
        output.write(pc.dim(`· 会话 ${e.sessionId.slice(0, 8)} · ${this.cfg.provider}/${this.cfg.model} · ${this.cfg.permissionMode}\n`));
        break;
      case 'turn_start':
        break;
      case 'reasoning_delta':
        this.reasoningBuf += e.delta;
        if (this.cfg.foldReasoning) {
          // Folded: just a single dim line, redrawn with carriage return.
          if (this.reasoningBuf.length % 40 < e.delta.length) {
            output.write(pc.dim(`\r… 思考中 (${this.reasoningBuf.length} 字)   `));
          }
          this.lineOpen = false;
        } else {
          output.write(pc.dim(e.delta));
          this.lineOpen = true;
        }
        break;
      case 'text_delta':
        if (this.reasoningBuf && this.cfg.foldReasoning) output.write('\r' + ' '.repeat(40) + '\r');
        this.reasoningBuf = '';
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
        break;
      case 'agent_end':
        if (e.reason === 'aborted') output.write(pc.yellow('\n[已中断]\n'));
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
    this.todos = todos;
    const done = todos.filter((t) => t.status === 'completed').length;
    output.write(pc.dim(`  ☑ 任务清单 ${done}/${todos.length}\n`));
  }
}

function truncate(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n) + '…' : one;
}

// ---------- Approval prompts ----------

async function askInteractive(callId: CallId, name: string, reason: string): Promise<ApprovalDecision> {
  const rl = createInterface({ input, output });
  const answer = await new Promise<string>((resolve) => {
    rl.question(pc.bold(`允许？ [y]允许 / [n]拒绝 / [c]取消 (${name}): `), resolve);
  });
  rl.close();
  const a = answer.trim().toLowerCase();
  if (a === 'y' || a === 'yes') return 'accept';
  if (a === 'c' || a === 'cancel') return 'cancel';
  return 'decline';
}

function askJson(callId: CallId, name: string, reason: string): Promise<ApprovalDecision> {
  // Headless is fail-closed: no answerer -> deny (ADR 0001).
  return Promise.resolve('decline');
}

// ---------- Runs ----------

async function runOnce(cfg: Config, session: Session, prompt: string, mode: Mode): Promise<void> {
  const renderer = mode === 'interactive' ? new Renderer(cfg) : undefined;
  const sink = mode === 'json' ? jsonSink() : mode === 'print' ? printSink() : (e: StreamEvent) => renderer?.handle(e);
  const controller = new AbortController();

  if (mode === 'interactive') {
    // Ctrl-C aborts the current run (but keeps the session).
    const onSigint = () => controller.abort();
    process.once('SIGINT', onSigint);
    controller.signal.addEventListener('abort', () => process.removeListener('SIGINT', onSigint), { once: true });
  }

  const loop = new AgentLoop(cfg, session);
  await loop.run({
    prompt,
    signal: controller.signal,
    askApproval: mode === 'interactive' ? askInteractive : askJson,
    onEvent: sink,
    onTodos: (t) => renderer?.onTodos(t),
  });
}

async function interactive(cfg: Config, session: Session): Promise<void> {
  output.write(pc.bold('\nllm-harness') + pc.dim(' — 输入任务，Ctrl+C 中断当前运行，Ctrl+D 退出\n\n'));
  const rl = createInterface({ input, output, prompt: pc.cyan('❯ ') });
  rl.prompt();
  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) { rl.prompt(); return; }
    if (text === '/exit' || text === '/quit') { rl.close(); return; }
    if (text === '/new') {
      rl.close();
      const fresh = Session.create(cfg);
      output.write(pc.dim(`· 新会话 ${fresh.id.slice(0, 8)}\n`));
      await interactive(cfg, fresh);
      return;
    }
    rl.pause();
    try { await runOnce(cfg, session, text, 'interactive'); }
    finally { rl.resume(); rl.prompt(); }
  });
  rl.on('close', () => { output.write('\n'); process.exit(0); });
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

      // Headless output must stay clean for piping: no session chrome.
      if (mode === 'interactive') {
        output.write(pc.dim(`· 会话 ${session.id}　${cfg.provider}/${cfg.model}　日志 ${session.file}\n`));
      }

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
