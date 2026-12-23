import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  /^(ls|pwd|cat|head|tail|wc|which|where|echo|type|find|rg|grep|git\s+(status|log|diff|show|branch|remote\s+-v|ls-files)|node\s+--version|npm\s+--version|pnpm\s+--version|tsc\s+--version|tree|file|stat|du|df|date|whoami|hostname|uname)(\s|$)/i;
// NOTE: `env`/`printenv` were removed from the allowlist — dumping the
// environment hands credential-shaped variables to the model.

/** Patterns that always require a one-shot approval, even in workspace-write. */
const SENSITIVE =
  /\b(rm|rmdir|del|erase|rd|mv|move|cp|copy|xcopy|robocopy|chmod|chown|takeown|icacls|cacls|sudo|su|runas|mklink|npm\s+(install|i|ci|uninstall|publish|run)|pnpm\s+(add|install|i|remove|publish|run)|yarn\s+(add|install)|pip3?\s+install|apt|brew|curl|wget|certutil|bitsadmin|mshta|msiexec|regsvr32|rundll32|wmic|wscript|cscript|Invoke-WebRequest|iwr|Remove-Item|Move-Item|Copy-Item|git\s+(push|reset|clean|rebase|commit|checkout|merge|tag|stash|clone|fetch|pull|config)|docker|kubectl|helm|terraform|aws|kill|taskkill|pkill|shutdown|reboot|reg|net|netsh|sc|vssadmin|bcdedit|schtasks|Set-ExecutionPolicy|Format-Volume|diskpart|ssh|scp|rsync|npx|node|nodejs|python3?|py|powershell|pwsh|cmd|bash|sh|wsl|bun|bunx|deno)\b/i;

/** cmd.exe expansion/escape characters: `%VAR%`, `!VAR!`, `^`-escaping. */
const CMD_EXPANSION = /[%!^]/;

/**
 * Generic scanner: split on top-level separator characters, IGNORING anything
 * inside single/double quotes. Returns the segments between separators
 * (separators themselves are dropped).
 */
function splitOnSeparators(
  command: string,
  isSep: (ch: string, next: string) => boolean,
  isWin = process.platform === "win32",
): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let escaped = false;
  const chars = [...command];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    // ADR 0041: backslash escapes the next character (keeps POSIX quoting and
    // the common `\"` idiom working). cmd.exe has no single-quote strings —
    // honouring `'` there let `echo hi '>' out.txt` bypass the redirect check
    // while cmd.exe still wrote the file.
    // POSIX backslash escapes the next character. cmd.exe does NOT: `\` is an
    // ordinary path character, so `\"` closes the quote there. Treating it as
    // an escape on Windows let `echo "a\" & calc.exe` look like one quoted
    // segment while cmd.exe ran two commands (audit H2).
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (!isWin && ch === "\\") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || (!isWin && ch === "'")) {
      quote = ch;
      cur += ch;
      continue;
    }
    // ADR 0041: `>&1` / `2>&1` / `>&-` are file-descriptor duplication, not
    // command separators — a bare `&` there must stay inside the segment.
    const isFdDup =
      ch === "&" &&
      cur.endsWith(">") &&
      (/\d/.test(chars[i + 1] ?? "") || chars[i + 1] === "-");
    if (!isFdDup && isSep(ch, chars[i + 1] ?? "")) {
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

/**
 * Split on ALL shell operators: `&&`, `||`, `;`, `|`, single `&` and newlines.
 * ADR 0041: cmd.exe treats a single `&` and a literal newline as command
 * separators; omitting them let `ls & rd /s /q ...` pass the read-only gate.
 */
export function splitShellSegments(command: string): string[] {
  return splitOnSeparators(
    command,
    (ch) => ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "\r",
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
export function hasUnquotedRedirect(
  command: string,
  isWin = process.platform === "win32",
): boolean {
  let quote: string | null = null;
  let escaped = false;
  const chars = [...command];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    // ADR 0041 + audit H2: cmd.exe does NOT treat `'` as a quote and does NOT
    // use backslash escaping; only `"` quotes on Windows. A backslash is a
    // literal character there, so `\"` closes the quote and `\>` still
    // redirects.
    if (!isWin && ch === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || (!isWin && ch === "'")) {
      quote = ch;
      continue;
    }
    // ADR 0041: `<` is an input redirection and can overwrite/read files too.
    if (ch === ">" || ch === "<") {
      // Check if this is file descriptor redirection like `>&1`, `2>&1`, `>&-`
      if (
        ch === ">" &&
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
  // `cmd:<digest>` keys are hashes, not command text — never scan them (the
  // literal "cmd" prefix would otherwise always trip SENSITIVE).
  if (scope && !scope.startsWith("cmd:") && SENSITIVE.test(scope)) return true;
  if (/\bfind\b.*\s(-delete|-exec\b)/i.test(trimmed)) return true;
  if (
    /\b(node\s+(-e|--eval)|python\d*\s+-c|bash\s+-c|sh\s+-c|powershell|pwsh|cmd\s+\/c)\b/i.test(
      trimmed,
    )
  )
    return true;
  // `git -c key=val` injects config; `-C dir` only changes directory.
  if (/\bgit\s+[^\n]*\s-c\b/.test(trimmed)) return true;
  if (/\$\([^)]+\)|`[^`]+`/.test(trimmed)) return true;
  return false;
}

/**
 * Does this command launch a system GUI browser/viewer (Edge/Chrome/
 * Explorer/Photos…) that pops a window onto the user's desktop?
 * Models reach for `start msedge …file.png` to eyeball renders despite
 * the standing prompt rule — so the bash tool soft-gates these behind
 * an approval (never a hard block: the user may genuinely want the
 * external window, and the approval text steers them to the built-in
 * background browser instead).
 */
export function guiLauncherHit(command: string): boolean {
  const c = command;
  // Direct browser binary aimed at a window/page.
  if (/\b(msedge|chrome|chromium|firefox|brave)(\.exe)?\b[^&\n;|]*?(--new-window|--new-tab|file:\/\/|https?:\/\/)/i.test(c)) return true;
  // start / Start-Process launching a browser or viewer binary.
  if (/\b(start|Start-Process)\b[^&\n;|]*\b(msedge|chrome|chromium|firefox|brave|explorer|mspaint)(\.exe)?\b/i.test(c)) return true;
  // start / Start-Process opening a document/image via the default app.
  if (/\b(start|Start-Process)\b[^&\n;|]*\.(png|jpe?g|gif|webp|bmp|pdf|html?|docx?|pptx?|xlsx?)\b/i.test(c)) return true;
  // explorer <path>, mspaint, xdg-open, macOS open -a.
  if (/\bexplorer(\.exe)?\s+["']?[a-z]:/i.test(c)) return true;
  if (/\bmspaint(\.exe)?\b/i.test(c)) return true;
  if (/\bxdg-open\b|\bopen\s+-a\b/i.test(c)) return true;
  return false;
}

/**
 * Argument-level traps inside nominally read-only commands. The
 * program allowlist alone is not enough: `cat ~/.ssh/id_rsa` reads
 * credentials, `rg --pre <cmd>` EXECUTES a processor command,
 * `git diff --output=file` writes a file, and `find -exec` runs
 * arbitrary programs — all previously auto-allowed in read-only
 * mode (and prompt-free in agent mode) because the segment started
 * with a whitelisted program name.
 */
function readOnlySegmentDenied(seg: string): boolean {
  // Credential-shaped path arguments (home-relative or bare filenames).
  if (CRED_DIRS.test(seg)) return true;
  if (/\bid_(rsa|ed25519|ecdsa|dsa)\b/i.test(seg)) return true;
  if (CRED_FILES.test(seg)) return true;
  // Harness runtime state (other sessions, scripts, spill) is never read-only
  // inspection material for an explore child.
  if (/(^|[\s"'=:(\/\\])\.harness([\/\\]|$)/i.test(seg)) return true;
  // rg/grep processor execution.
  if (/^\s*(rg|grep)\b/i.test(seg) && /--pre(=|\s|--pre-glob\b)/.test(seg)) return true;
  // git diff-family writing to a file / executing external diff helpers.
  if (
    /^\s*git\s+(diff|show|log)\b/i.test(seg) &&
    /--(?:output|ext-diff|no-index|textconv)(=|\s|$)/.test(seg)
  )
    return true;
  // `git branch <name>` creates/mutates refs; only listing flags are read-only.
  const branch = /^\s*git\s+branch\b(.*)$/i.exec(seg);
  if (branch) {
    const rest = branch[1]!.trim();
    if (rest) {
      for (const tok of rest.split(/\s+/)) {
        if (
          !/^-(a|r|v|vv|l|list|all|remotes|verbose|show-current|no-color|no-column|color(?::\w+)?|column(?::\w+)?|sort=.*|format=.*|abbrev=\d+|no-abbrev|ignore-case|no-merged|merged|contains|no-contains|points-at)$/.test(
            tok,
          ) &&
          !/^--(list|all|remotes|verbose|show-current|no-color|no-column|ignore-case|no-abbrev|color(=.*)?|column(=.*)?|sort=.*|format=.*|abbrev=\d+|merged(=.*)?|no-merged(=.*)?|contains(=.*)?|no-contains(=.*)?|points-at(=.*)?)$/.test(
            tok,
          )
        ) {
          return true;
        }
      }
    }
  }
  // find action flags that execute or write (including -execdir/-ok/-okdir).
  if (
    /^\s*find\b/i.test(seg) &&
    /-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)(?:\s|$)/.test(
      seg,
    )
  )
    return true;
  return false;
}

/** True when any token looks like a path outside the workspace cwd. */
function segmentHasEscapingPath(seg: string): boolean {
  const tokens = seg.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  for (const raw of tokens) {
    let tok = raw;
    if (
      (tok.startsWith('"') && tok.endsWith('"')) ||
      (tok.startsWith("'") && tok.endsWith("'"))
    ) {
      tok = tok.slice(1, -1);
    }
    const candidates = [tok];
    const eq = tok.indexOf("=");
    if (eq > 0) candidates.push(tok.slice(eq + 1));
    for (const c of candidates) {
      if (!c) continue;
      if (/^[a-zA-Z]:/.test(c)) return true; // drive-absolute (C:\...)
      if (c.startsWith("/") || c.startsWith("\\")) return true; // root / UNC
      if (c === "~" || c.startsWith("~/") || c.startsWith("~\\")) return true;
      if (/(^|[\\/])\.\.([\\/]|$)/.test(c)) return true; // parent traversal
    }
  }
  return false;
}

const CRED_DIRS =
  /(^|[\s"'=:(\/\\])(~|\$HOME|\$env:USERPROFILE|\$env:HOME|%USERPROFILE%|%HOME%)[\/\\](\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.claude|\.azure|\.config[\/\\]gcloud)\b/i;
const CRED_FILES =
  /(^|[\s"'=:(\/\\])(\.git-credentials|\.npmrc|\.netrc|_netrc|\.pypirc|\.claude\.json|\.claude|\.env(?!\.(example|sample|template)\b)|credentials(\.[a-z0-9]+)?|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|[^ \t"'=/\\]*credential[^ \t"'=/\\]*)(?=$|[\s"'\/\\:])/i;

/** Read-only allowlist + argument traps + sensitive-command screen. */
function isSafeReadOnlySegment(seg: string): boolean {
  // cmd.exe expands `%VAR%`/`!VAR!` even inside quotes and treats `^` as an
  // escape; POSIX shells expand `$`/backticks. Anything expandable is not a
  // provably read-only command.
  if (process.platform === "win32" ? CMD_EXPANSION.test(seg) : /[$`]/.test(seg))
    return false;
  return (
    READ_ONLY.test(seg) &&
    !readOnlySegmentDenied(seg) &&
    !segmentHasEscapingPath(seg) &&
    !isSensitiveCommand(seg)
  );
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
      segs.length > 0 && segs.every((s) => isSafeReadOnlySegment(s));
    return allReadOnly ? "allow" : "deny";
  }
  if (hasUnquotedRedirect(trimmed)) return "ask";
  if (isSensitiveCommand(trimmed)) return "ask";

  // Quote-aware segments: `grep -E "a|b"` must not split, `git status | head` must.
  const parts = splitShellSegments(trimmed);
  if (parts.length > 1) {
    if (parts.some((p) => isSensitiveCommand(p))) return "ask";
    // ADR 0041: a compound is only as safe as its LEAST safe segment. A single
    // unknown command is now "ask" too, so a compound of unknowns must ask.
    return parts.every((p) => isSafeReadOnlySegment(p)) ? "allow" : "ask";
  }

  // ADR 0041: deny-by-default. Only the explicit read-only allowlist runs
  // without a prompt; everything else (node scripts, npx, package scripts,
  // LOLBins, ...) requires confirmation. The old catch-all `return "allow"`
  // made "workspace-write" equivalent to "no sandbox at all".
  return isSafeReadOnlySegment(trimmed) ? "allow" : "ask";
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
 * Shell syntax that makes a command line more than one simple invocation:
 * separators, redirection, sub-shells, and cmd.exe/POSIX expansion or
 * escape characters (`%VAR%`, `!VAR!`, `^x`, `` ` ``, `$`).
 */
const APPROVAL_META = /[&|;<>()\n\r`$%!^]/;
/** Flags that turn a nominally simple command into execution/write. */
const APPROVAL_DANGEROUS_FLAG =
  /\s(?:-c|--exec-path\S*|--exec\S*|--pre\S*|--output\S*|--output|-exec(?:dir)?|--ext-diff|--no-index|--textconv|-delete|-ok(?:dir)?|-fprint0?|-fprintf|-fls|--upload-pack\S*|--pager\S*|--config\S*)(?:\s|=|$)/;

function commandDigestScope(normalized: string): string {
  const digest = createHash("sha256")
    .update(normalized)
    .digest("hex")
    .slice(0, 16);
  return `cmd:${digest}`;
}

/**
 * The authorization key for "always allow in this session" (ADR 0030, audit H1).
 *
 * Only a SIMPLE single command may fall back to a family key
 * (`<program> <subcommand>` for package managers/VCS). Anything compound or
 * quoted-with-metacharacters — `git push && calc.exe`, `npm run build && del`,
 * `git push "x" & calc`, `%VAR%`/`^`/`$` tricks, redirection, dangerous flags —
 * is bound to a digest of the WHOLE normalized command line, so remembering
 * one approval can never widen into a different command. Non-package programs
 * (rm, node, python, powershell, cmd, wscript, ...) are always digest-bound.
 */
export function approvalScope(command: string): string {
  const t = command.trim().replace(/\s+/g, " ");
  if (!t) return "";
  if (APPROVAL_META.test(t) || APPROVAL_DANGEROUS_FLAG.test(t)) {
    return commandDigestScope(t);
  }

  // Package managers and VCS: the subcommand is what the user means. `git
  // status` and `git push` are entirely different risks.
  const parts = t.split(" ");
  const head = (parts[0] ?? "").toLowerCase();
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
    // Flags only (`git --version`): no subcommand to key on → bind the exact line.
    return commandDigestScope(t);
  }
  // Generic programs (rm/node/python/powershell/...) are never family-wide.
  return commandDigestScope(t);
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
        "输出过大时会落盘并给出路径。" +
        "注意：workspace-write 只围栏文件工具，bash 以当前用户权限运行，不是操作系统沙箱；" +
        "需要真正隔离请用 HARNESS_SANDBOX=wsl2。",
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
          segs.length > 0 && segs.every((s) => isSafeReadOnlySegment(s));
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

      // Soft gate for GUI launchers: in Full Access the verdict below
      // is "allow", so without this the model can pop desktop windows
      // unasked. Asking (not blocking) keeps the legitimate "open it
      // for me" case one click away while defaulting to background.
      if (
        !readOnly &&
        ctx.permissionMode === "danger-full-access" &&
        guiLauncherHit(a.command)
      ) {
        const ans = await ctx.askApproval(
          `命令会调起外部浏览器/查看器并弹到桌面：\n${a.command}\n如只是查看本地图片或渲染结果，请拒绝并改用内置浏览器：browser_navigate 打开 file:// 地址后 browser_screenshot 查看（后台运行，不弹窗）。`,
          { scope: `gui-launch:${approvalScope(a.command) ?? "viewer"}` },
        );
        const accepted =
          ans.decision === "accept" || ans.decision === "accept_session";
        if (!accepted) return refusalResult(ans, "调起外部浏览器/查看器");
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
              // ADR 0045: own process group so timeout can kill the whole tree.
              detached: true,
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
        // ADR 0045: hard byte cap — `dir /s C:\` used to allocate GBs before
        // any truncation happened. Keep at most ~4x the visible char budget.
        const MAX_OUTPUT_BYTES = Math.max(1, cfg.bashMaxChars) * 4;
        let outBytes = 0;
        let errBytes = 0;
        let outputTruncated = false;
        const decode = (buf: Buffer): string =>
          isWin ? decodeWindowsOutput(buf) : buf.toString("utf8");
        /** Bytes accumulated so far, cheaply, for the progress preview only. */
        let lastUpdate = 0;

        child.stdout?.on("data", (d: Buffer) => {
          if (outBytes < MAX_OUTPUT_BYTES) {
            outChunks.push(d);
            outBytes += d.length;
          } else outputTruncated = true;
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
          if (errBytes < MAX_OUTPUT_BYTES) {
            errChunks.push(d);
            errBytes += d.length;
          } else outputTruncated = true;
        });

        const timer = setTimeout(() => {
          killed = true;
          if (process.platform === "win32" && child.pid) {
            // ADR 0045: synchronous + verified; an async taskkill that fails
            // silently used to leave orphan processes after every timeout.
            try {
              spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
                windowsHide: true,
                timeout: 5000,
                stdio: "ignore",
              });
            } catch {
              child.kill();
            }
          } else {
            // ADR 0045: kill the whole process group, not just the shell —
            // `bash -c "sleep 1000 &"` used to orphan the sleeper.
            try {
              process.kill(-child.pid!, "SIGKILL");
            } catch {
              child.kill("SIGKILL");
            }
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
              outputTruncated && `\n--- error ---\n输出超过 ${MAX_OUTPUT_BYTES} 字节，后续内容已丢弃`,
              signal && `\n[killed by signal: ${signal}]`,
              !signal && `\n[exit code: ${code ?? "null"}]`,
            ]
              .filter(Boolean)
              .join(""),
          );

          const failed = (code ?? 1) !== 0 || killed || !!signal;
          resolve(
            out.length > cfg.bashMaxChars
              ? finalizeResult(out, cfg, failed, "bash", cfg.bashMaxChars)
              : { content: out, isError: failed || undefined },
          );
        });
      });
    },
  };
}
