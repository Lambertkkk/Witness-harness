import { spawnSync } from 'node:child_process';
import { z, toJSONSchema } from '../core/zod.js';
import type { Config, ToolDef, ToolContext, ToolResult } from '../core/types.js';
import { finalizeResult } from './helpers.js';

const bashSchema = z.object({
  command: z.string().describe('要执行的命令'),
  cwd: z.string().optional().describe('工作目录，默认当前工作区'),
  timeoutMs: z.number().int().min(1000).optional().describe('超时毫秒，默认 300000'),
});

/** Read-only commands that are safe to auto-allow (ADR 0002 / D8). */
const READ_ONLY = /^(ls|pwd|cat|head|tail|wc|which|where|echo|type|find|rg|grep|git\s+(status|log|diff|show|branch|remote\s+-v|ls-files)|node\s+--version|npm\s+--version|pnpm\s+--version|tsc\s+--version|tree|file|stat|du|df|date|whoami|hostname|uname|printenv|env)(\s|$)/i;

/** Patterns that always require a one-shot approval, even in workspace-write. */
const SENSITIVE =
  /\b(rm|rmdir|del|erase|mv|move|cp|copy|chmod|chown|sudo|su|runas|npm\s+(install|i|ci|uninstall|publish)|pnpm\s+(add|install|i|remove|publish)|yarn\s+add|pip\s+install|apt|brew|curl|wget|Invoke-WebRequest|iwr|git\s+(push|reset|clean|rebase|commit|checkout|merge|tag|stash)|docker|kill|taskkill|shutdown|reboot|reg|netsh|schtasks|Set-ExecutionPolicy|Format-Volume|diskpart|ssh|scp|rsync)\b/i;

/** Dangerous shell composition that can hide a sensitive command. */
const SHELL_COMPOSITION = /(&&|\|\||;|\||`|\$\(|>\s*\/|>>\s*\/|\beval\b|\bexec\b|Invoke-Expression|\biex\b)/;

export function classifyCommand(command: string, mode: Config['permissionMode']): 'allow' | 'ask' | 'deny' {
  if (mode === 'danger-full-access') return 'allow';
  if (mode === 'read-only') return 'ask';
  const trimmed = command.trim();
  if (SENSITIVE.test(trimmed) || SHELL_COMPOSITION.test(trimmed)) return 'ask';
  if (READ_ONLY.test(trimmed)) return 'allow';
  // Unknown commands in workspace-write: allow, but the process is still confined
  // to the workspace by cwd and the user can see it in the TUI.
  return 'allow';
}

export function buildBashTool(cfg: Config): ToolDef {
  return {
    name: 'bash',
    label: '执行命令',
    description:
      '在终端执行一条命令并返回输出。' +
      '用于跑测试、构建、git 状态查询等。' +
      '删除文件、安装依赖、push、网络请求、命令组合（&&/||/管道）等操作会先向你确认。' +
      '输出过大时会落盘并给出路径。',
    parameters: toJSONSchema(bashSchema),
    parallel: false, // exclusive: serializes with other writes
    category: 'execute',
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const a = bashSchema.parse(args);
      const verdict = classifyCommand(a.command, ctx.permissionMode);
      if (verdict === 'ask') {
        const ok = await ctx.askApproval(`执行命令：${a.command}`);
        if (!ok) return { content: '用户拒绝了此次命令执行。', isError: true };
      }
      if (verdict === 'deny') {
        return { content: `[sandbox: 当前模式拒绝执行 ${a.command}]`, isError: true };
      }

      const cwd = a.cwd ? ctx.resolvePath(a.cwd) : ctx.cwd;
      const timeout = a.timeoutMs ?? cfg.toolTimeoutMs;
      const isWin = process.platform === 'win32';
      const shell = isWin ? (process.env.ComSpec ?? 'powershell.exe') : (process.env.SHELL ?? '/bin/bash');
      const flag = isWin ? '-Command' : '-c';

      const r = spawnSync(shell, [flag, a.command], {
        cwd,
        encoding: 'utf8',
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        signal: ctx.signal,
        env: { ...process.env },
      });

      const stdout = r.stdout ?? '';
      const stderr = r.stderr ?? '';
      const out = [
        `$ ${a.command}`,
        stdout && `\n--- stdout ---\n${stdout}`,
        stderr && `\n--- stderr ---\n${stderr}`,
        r.error && `\n--- error ---\n${r.error.message}`,
        `\n[exit code: ${r.status ?? 'null'}]`,
      ].filter(Boolean).join('');

      const failed = (r.status ?? 1) !== 0 || !!r.error;
      const capped = out.length > cfg.bashMaxChars
        ? finalizeResult(out, cfg, failed, 'bash')
        : { content: out, isError: failed || undefined };
      return capped;
    },
  };
}
