import { spawn } from "node:child_process";
import { z, toJSONSchema } from "../core/zod.js";
import type {
  Config,
  ToolDef,
  ToolContext,
  ToolResult,
} from "../core/types.js";
import { detectWsl, runInWsl } from "./wsl.js";
import { finalizeResult, refusalResult } from "./helpers.js";
import { cleanChildEnv, redactSecrets } from "./env.js";

/** Slices the trailing `maxBytes` from an array of chunks in O(1) without full concat. */
function getBufferTail(chunks: Buffer[], maxBytes = 2000): Buffer {
  if (!chunks.length) return Buffer.alloc(0);
  let bytes = 0;
  let start = chunks.length - 1;
  while (start >= 0 && bytes < maxBytes) {
    bytes += chunks[start]!.length;
    start--;
  }
  const slice = chunks.slice(start + 1);
  const combined = Buffer.concat(slice);
  return combined.length > maxBytes
    ? combined.subarray(combined.length - maxBytes)
    : combined;
}

const bashSchema = z.object({
  command: z.string().describe("要执行的命令"),
  cwd: z.string().optional().describe("工作目录，默认当前工作区"),
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .optional()
    .describe("超时毫秒，默认 300000"),
});

/** Read-only commands that are safe to auto-allow (ADR 0002 / D8). */
const READ_ONLY =
  /^(ls|pwd|cat|head|tail|wc|which|where|echo|type|find|rg|grep|git\s+(status|log|diff|show|branch|remote\s+-v|ls-files)|node\s+--version|npm\s+--version|pnpm\s+--version|tsc\s+--version|tree|file|stat|du|df|date|whoami|hostname|uname|printenv|env)(\s|$)/i;

/** Patterns that always require a one-shot approval, even in workspace-write. */
const SENSITIVE =
  /\b(rm|rmdir|del|erase|mv|move|cp|copy|chmod|chown|sudo|su|runas|npm\s+(install|i|ci|uninstall|publish)|pnpm\s+(add|install|i|remove|publish)|yarn\s+add|pip\s+install|apt|brew|curl|wget|Invoke-WebRequest|iwr|git\s+(push|reset|clean|rebase|commit|checkout|merge|tag|stash)|docker|kill|taskkill|shutdown|reboot|reg|netsh|schtasks|Set-ExecutionPolicy|Format-Volume|diskpart|ssh|scp|rsync)\b/i;

/**
 * Generic scanner: split on top-level separator characters, IGNORING anything
 * inside single/double quotes. Returns the segments between separators
 * (separators themselves are dropped).
 */
function splitOnSeparators(
  command: string,
  isSep: (ch: string, next: string) => boolean,
): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let escaped = false;
  const chars = [...command];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    // A backslash escapes the NEXT character (both inside and outside quotes),
    // so `"He said \"hello\"; next"` must not close the string at the inner `"`.
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (isSep(ch, chars[i + 1] ?? "")) {
      parts.push(cur);
      cur = "";
      // consume two-char operators (&&, ||)
      if ((ch === "&" || ch === "|") && chars[i + 1] === ch) i++;
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/** Split on all shell operators (&&, ||, ;, |), quote-aware. */
export function splitShellSegments(command: string): string[] {
  return splitOnSeparators(
    command,
    (ch, next) => ch === ";" || ch === "|" || (ch === "&" && next === "&"),
  )
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * cmd.exe has no `;` command separator (bash-isms from the model fail with
 * garbled errors). Rewrite top-level `;` into `&&` — quote-aware, so strings
 * like `python -c "a; b"` or `git commit -m "feat; fix"` are untouched.
 * Pipes and &&/& are left alone (cmd.exe understands them natively).
 */
export function rewriteWindowsSeparators(command: string): string {
  const parts = splitOnSeparators(command, (ch) => ch === ";").map((p) =>
    p.trim(),
  );
  while (parts.length && !parts[parts.length - 1]) parts.pop();
  if (parts.length < 2) return command;
  return parts.join(" && ");
}

/**
 * Detect unquoted file redirection operators (>, >>, &>, 1>, 2> out.txt).
 * Explicitly ignores file descriptor duplication (>&1, 2>&1, 2>&-, >&2).
 */
export function hasUnquotedRedirect(command: string): boolean {
  let quote: string | null = null;
  let escaped = false;
  const chars = [...command];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") {
      // Check if this is file descriptor redirection like `>&1`, `2>&1`, `>&-`
      if (
        chars[i + 1] === "&" &&
        (/\d/.test(chars[i + 2] ?? "") || chars[i + 2] === "-")
      ) {
        i += 2;
        continue;
      }
      return true;
    }
  }
  return false;
}

/**
 * Test whether a command or segment is potentially destructive or sensitive.
 * Checks direct regex, flag-stripped approvalScope (e.g. `git -C repo push`, `npm --silent install`),
 * destructive find flags (`-delete`, `-exec`), and inline script executions (`node -e`, `python -c`).
 */
export function isSensitiveCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (SENSITIVE.test(trimmed)) return true;
  const scope = approvalScope(trimmed);
  if (scope && SENSITIVE.test(scope)) return true;
  if (/\bfind\b.*\s(-delete|-exec\b)/i.test(trimmed)) return true;
  if (
    /\b(node\s+(-e|--eval)|python\d*\s+-c|bash\s+-c|sh\s+-c|powershell|pwsh|cmd\s+\/c)\b/i.test(
      trimmed,
    )
  )
    return true;
  if (/\bgit\s+[^\n]*\s-c\b/i.test(trimmed)) return true;
  if (/\$\([^)]+\)|`[^`]+`/.test(trimmed)) return true;
  return false;
}

export function classifyCommand(
  command: string,
  mode: Config["permissionMode"],
): "allow" | "ask" | "deny" {
  if (mode === "danger-full-access") return "allow";
  const trimmed = command.trim();
  if (mode === "read-only") {
    if (!trimmed || hasUnquotedRedirect(trimmed)) return "deny";
    const segs = splitShellSegments(trimmed);
    const allReadOnly =
      segs.length > 0 &&
      segs.every((s) => READ_ONLY.test(s) && !isSensitiveCommand(s));
    return allReadOnly ? "allow" : "deny";
  }
  if (hasUnquotedRedirect(trimmed)) return "ask";
  if (isSensitiveCommand(trimmed)) return "ask";

  // Quote-aware segments: `grep -E "a|b"` must not split, `git status | head` must.
  const parts = splitShellSegments(trimmed);
  if (parts.length > 1) {
    if (parts.some((p) => isSensitiveCommand(p))) return "ask";
    // ADR 0030: a compound must be judged by the same rule as a single command.
    // The old code additionally required EVERY segment to be READ_ONLY, so
    // `cd src && node build.js` prompted while the identical `node build.js` —
    // which falls through to the allow below — ran freely. Since a single
    // command is allowed unless SENSITIVE, "no sensitive segment" is the
    // consistent verdict here too; the destructive half is still gated above.
    return "allow";
  }

  if (READ_ONLY.test(trimmed)) return "allow";
  return "allow";
}

/**
 * Flags whose VALUE is the following word, so the next token is not the
 * subcommand (ADR 0031). Without this, `git -C repo push` would scope to
 * `git repo`.
 */
const FLAGS_WITH_VALUE = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--cwd",
  "--prefix",
  "--namespace",
  "--registry",
  "--filter",
  "-f",
  "-o",
  "-e",
  "-p",
]);

/**
 * The authorization key for "always allow in this session" (ADR 0030).
 *
 * The old signature was the exact command text, so approving `git push origin
 * feat-1` did NOT cover `git push origin feat-2` — every push re-prompted and
 * the option read as broken. Key on the program plus its subcommand instead:
 * `git push`, `pnpm install`, `rm`. Danger is re-checked separately, so a
 * broader key never silently authorizes something SENSITIVE on its own.
 */
export function approvalScope(command: string): string {
  const t = command.trim().replace(/\s+/g, " ");
  const parts = t.split(" ");
  const head = (parts[0] ?? "").toLowerCase();
  if (!head) return t;

  // Package managers and VCS: the subcommand is what the user means. `git
  // status` and `git push` are entirely different risks.
  const scoped = new Set([
    "git",
    "npm",
    "pnpm",
    "yarn",
    "pip",
    "pip3",
    "cargo",
    "go",
    "docker",
    "kubectl",
    "dotnet",
  ]);
  if (scoped.has(head)) {
    // ADR 0031: actually SKIP flags instead of giving up on them. The old code
    // returned the bare program name as soon as parts[1] started with "-", so
    // `git -C repo push` scoped to `git` — approving it once then silently
    // authorised `git reset --hard` and `git push -f` for the whole session.
    let i = 1;
    while (i < parts.length) {
      const p = (parts[i] ?? "").toLowerCase();
      if (!p.startsWith("-")) return `${head} ${p}`;
      // Flags that consume the next word as their value.
      if (FLAGS_WITH_VALUE.has(p)) i += 2;
      else i += 1;
    }
    return head;
  }
  return head;
}

/**
 * Decode a Windows child process's piped output (ADR 0028).
 *
 * The console code page on a zh-CN Windows is CP936 (GBK), and `cmd` does NOT
 * transcode output written to a pipe, so the bytes are GBK regardless of what
 * `chcp` says. Setting `CHCP=65001` as an environment variable is inert — chcp
 * is a command, not a setting. Valid UTF-8 wins (many tools emit UTF-8
 * regardless of code page); anything else falls back to GBK.
 *
 * Exported so the decision can be tested without depending on the code page of
 * whatever terminal the tests happen to run in.
 */
export function decodeWindowsOutput(buf: Buffer): string {
  const utf8 = buf.toString("utf8");
  // U+FFFD means the byte sequence was not valid UTF-8.
  if (!utf8.includes("\uFFFD")) return utf8;
  try {
    return new TextDecoder("gbk").decode(buf);
  } catch {
    return utf8;
  }
}

export function buildBashTool(
  cfg: Config,
  opts: { readOnly?: boolean } = {},
): ToolDef {
  const readOnly = opts.readOnly === true;
  return {
    name: "bash",
    label: "执行命令",
    description: readOnly
      ? "执行一条**只读**命令（ls/git log/git diff/grep 等）并返回输出。" +
        "写文件、删除、安装依赖、push、网络请求等一律被拒绝——本子 Agent 无写入权限。"
      : "在终端执行一条命令并返回输出。" +
        "用于跑测试、构建、git 状态查询等。" +
        "删除文件、安装依赖、push、网络请求、命令组合（&&/||/管道）等操作会先向你确认。" +
        "输出过大时会落盘并给出路径。",
    parameters: toJSONSchema(bashSchema),
    parallel: false, // exclusive: serializes with other writes
    category: "execute",
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const a = bashSchema.parse(args);

      // ADR 0015: the explore sub-agent may only run read-only commands.
      // Hard DENY (no approval path) — it has no user to ask.
      if (readOnly) {
        if (hasUnquotedRedirect(a.command)) {
          return {
            content: `[只读子 Agent] 拒绝执行重定向写文件命令：${a.command}`,
            isError: true,
          };
        }
        const segs = splitShellSegments(a.command.trim());
        const allReadOnly =
          segs.length > 0 &&
          segs.every((s) => READ_ONLY.test(s) && !isSensitiveCommand(s));
        if (!allReadOnly) {
          return {
            content:
              `[只读子 Agent] 拒绝执行非只读命令：${a.command}\n` +
              `允许的是 ls/cat/head/tail/grep/rg/find/git status|log|diff|show 等。` +
              `需要改动请返回结论，让主 Agent 执行。`,
            isError: true,
          };
        }
      }

      const verdict = classifyCommand(a.command, ctx.permissionMode);
      if (verdict === "ask" && !readOnly) {
        const ans = await ctx.askApproval(`执行命令：${a.command}`, {
          // ADR 0030: "always" covers the command family, not this exact string.
          scope: approvalScope(a.command),
        });
        const accepted =
          ans.decision === "accept" || ans.decision === "accept_session";
        if (!accepted) return refusalResult(ans, "此次命令执行");
      }
      if (verdict === "deny") {
        return {
          content: `[sandbox: 当前模式拒绝执行 ${a.command}]`,
          isError: true,
        };
      }

      const cwd = a.cwd ? ctx.resolvePath(a.cwd) : ctx.cwd;
      const timeout = a.timeoutMs ?? cfg.toolTimeoutMs;
      const isWin = process.platform === "win32";
      // cmd.exe is faster than PowerShell for simple commands
      const shell = isWin ? "cmd.exe" : (process.env.SHELL ?? "/bin/bash");

      // ADR 0029: opt-in WSL2 execution. The regex classifier cannot stop
      // `node -e "require('fs').rmSync(...)"`; a real Linux boundary can. Falls
      // back to the host when WSL is missing rather than refusing to work.
      if (process.env.HARNESS_SANDBOX === "wsl2") {
        const info = detectWsl();
        if (info.available) {
          ctx.onUpdate?.(`在 WSL2（${info.distro}）中执行…`);
          return runInWsl(a.command, {
            cwd,
            distro: info.distro,
            timeoutMs: timeout,
            signal: ctx.signal,
          }).then((r) => {
            const out = redactSecrets(
              [
                `$ ${a.command}`,
                r.stdout && `\n--- stdout ---\n${r.stdout}`,
                r.stderr && `\n--- stderr ---\n${r.stderr}`,
                `\n[exit code: ${r.code ?? "null"}]`,
              ]
                .filter(Boolean)
                .join(""),
            );
            return finalizeResult(out, cfg, (r.code ?? 1) !== 0, "bash");
          });
        }
        ctx.onUpdate?.(
          `WSL2 不可用（${info.reason ?? "未知原因"}），回退到宿主机执行`,
        );
      }

      return new Promise((resolve) => {
        // cmd.exe doesn't support `;` as command separator — rewrite top-level
        // `;` to `&&` (quote-aware: strings like "a; b" are left intact).
        const cmd = isWin ? rewriteWindowsSeparators(a.command) : a.command;
        // ADR 0028: on Windows pass the command through the SHELL rather than as
        // an argv entry. `spawn("cmd.exe", ["/d","/s","/c", cmd])` makes Node
        // apply its own argv quoting/escaping, so a command containing quotes —
        // `node -e "console.log(1+1)"` — reached cmd mangled and exited 0 with
        // EMPTY output, silently. With `shell: true` cmd parses the real
        // command line and the same input prints 2.
        const child = isWin
          ? spawn(cmd, {
              cwd,
              timeout,
              signal: ctx.signal,
              shell: true,
              windowsHide: true,
              env: cleanChildEnv({ PYTHONIOENCODING: "utf-8" }),
              stdio: ["ignore", "pipe", "pipe"],
            })
          : spawn(shell, ["-c", a.command], {
              cwd,
              timeout,
              signal: ctx.signal,
              env: cleanChildEnv({}),
              stdio: ["ignore", "pipe", "pipe"],
            });

        let stdout = "";
        let stderr = "";
        let killed = false;

        // ADR 0028: decode child output correctly on Windows.
        //
        // `CHCP=65001` as an ENV VAR does nothing — chcp is a command, not a
        // setting, and cmd does not transcode piped output anyway. A Chinese
        // Windows emits GBK (CP936) bytes, so `d.toString("utf8")` turned
        // 中文 into mojibake. Buffer everything and decide at the end: valid
        // UTF-8 wins, otherwise fall back to GBK.
        //
        // ADR 0029: do NOT re-concat + re-decode on every chunk. Doing that was
        // O(N^2): a 10MB output in ~1200 chunks spent 5.1s (measured), pegging
        // the event loop, versus 7.6ms when decoded once. Only the trailing
        // slice shown by onUpdate needs decoding while running.
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        const decode = (buf: Buffer): string =>
          isWin ? decodeWindowsOutput(buf) : buf.toString("utf8");
        /** Bytes accumulated so far, cheaply, for the progress preview only. */
        let outBytes = 0;
        let lastUpdate = 0;

        child.stdout?.on("data", (d: Buffer) => {
          outChunks.push(d);
          outBytes += d.length;
          // Stream partial output for long-running commands (redacted too).
          // Decode only the tail window (O(1) tail slice, never the whole buffer).
          const now = Date.now();
          if (outBytes > 5000 && now - lastUpdate > 100) {
            lastUpdate = now;
            const tail = getBufferTail(outChunks, 2000);
            ctx.onUpdate?.(redactSecrets(decode(tail).slice(-500)));
          }
        });
        child.stderr?.on("data", (d: Buffer) => {
          errChunks.push(d);
        });

        const timer = setTimeout(() => {
          killed = true;
          if (process.platform === "win32" && child.pid) {
            // Kill entire process tree on Windows (cmd.exe spawns children)
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
          } else {
            child.kill("SIGTERM");
          }
        }, timeout);

        child.on("error", (err) => {
          clearTimeout(timer);
          const out = redactSecrets(
            `$ ${a.command}\n--- error ---\n${err.message}\n[exit code: null]`,
          );
          resolve(finalizeResult(out, cfg, true, "bash"));
        });

        child.on("close", (code, signal) => {
          clearTimeout(timer);
          // ADR 0029: the single decode point for the whole output.
          stdout = decode(Buffer.concat(outChunks));
          stderr = decode(Buffer.concat(errChunks));
          const out = redactSecrets(
            [
              `$ ${a.command}`,
              stdout && `\n--- stdout ---\n${stdout}`,
              stderr && `\n--- stderr ---\n${stderr}`,
              killed && `\n--- error ---\n命令超时（${timeout}ms），已终止`,
              signal && `\n[killed by signal: ${signal}]`,
              !signal && `\n[exit code: ${code ?? "null"}]`,
            ]
              .filter(Boolean)
              .join(""),
          );

          const failed = (code ?? 1) !== 0 || killed || !!signal;
          resolve(
            out.length > cfg.bashMaxChars
              ? finalizeResult(out, cfg, failed, "bash")
              : { content: out, isError: failed || undefined },
          );
        });
      });
    },
  };
}
