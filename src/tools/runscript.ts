import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z, toJSONSchema } from "../core/zod.js";
import type {
  Config,
  ToolDef,
  ToolContext,
  ToolResult,
} from "../core/types.js";
import { finalizeResult, refusalResult } from "./helpers.js";
import { cleanChildEnv, redactSecrets } from "./env.js";
import { decodeWindowsOutput, guiLauncherHit } from "./bash.js";

/**
 * Parse a command-line argument string into an array of arguments,
 * respecting single and double quotes and escaped characters.
 */
export function parseCliArgs(input: string): string[] {
  const args: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let inToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "\\" && i + 1 < input.length && quote !== "'") {
      cur += input[++i];
      inToken = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      inToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        args.push(cur);
        cur = "";
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (inToken) {
    args.push(cur);
  }
  return args;
}

const runScriptSchema = z.object({
  language: z
    .enum(["js", "py"])
    .describe("脚本语言：js=Node.js(CommonJS)，py=Python3"),
  code: z
    .string()
    .min(1)
    .describe(
      "要运行的脚本源码。JS 用 require('node:fs') 读写文件；禁止拼 shell 命令",
    ),
  args: z.string().optional().describe("传给脚本的命令行参数（可省略）"),
});

/**
 * PTC (Programmatic Tool Calling) — P1.
 *
 * The model emits a short self-contained script and the harness runs it once in
 * a temp file, instead of round-tripping through write_file+bash. Saves ~80% of
 * the latency/tokens for bulk batch edits (rename 20 exports, add logging, ...).
 *
 * Safety: inherits the bash approval chain. The script SOURCE is scanned for
 * dangerous operations (spawning processes, network, eval, writing outside the
 * workspace, git write commands...). A script with any danger signal goes
 * through `askApproval`; a pure in-workspace file script is auto-allowed.
 */

/** Dangerous operations to look for in script source (PTC inherits bash approval). */
const DANGEROUS =
  /(child_process|\.spawn\(|\.exec\(|execSync\(|spawnSync\(|\.fork\(|getBuiltinModule|node:net|node:http|node:https|http\.|https\.|fetch\(|WebSocket|eval\(|new Function|process\.exit|process\.mainModule|process\.binding|process\s*\[|globalThis\s*\[|constructor\s*\.\s*constructor|\.constructor\s*\(|Reflect\s*\.\s*get|rmSync|\.unlinkSync|\.rmdirSync|writeFileSync\([^)]*["'`][/\\]|[\\\\/]:|shell:|Invoke-Expression|os\.system|os\.popen|os\.exec|os\.spawn|os\.fork|os\.remove|os\.unlink|os\.rmdir|__import__|importlib|import_module|getattr\s*\(|__builtins__|ctypes|subprocess|socket|requests\.|urllib|pathlib.*\.unlink|shutil\.rmtree|git\s+(push|reset|clean|rebase|commit|checkout|merge|tag|stash|rm)|npm\s+(install|i|ci)|pnpm\s+(add|install)|rm\s+-rf|sudo|su\s|require\s*\(\s*(?!['"](?:node:)?(?:fs|path|url|util|crypto)['"]\s*\))|import\s*\(|\.\.[/\\]|[a-zA-Z]:[/\\])/i;

/** Build the run_script tool (works for both DeepSeek and LongCat toolsets). */
export function buildRunScriptTool(cfg: Config): ToolDef {
  return {
    name: "run_script",
    label: "运行脚本",
    description:
      "直接运行一段几行的本地脚本（不再经过 write_file+bash）。" +
      "适合批量重命名、批量替换、批量生成同构代码等一次性编码任务。" +
      "language 用 js（Node.js, CommonJS）或 py（Python3）。" +
      "脚本默认以工作区为 cwd 在本地进程执行。" +
      "每段脚本（含每次修改和参数变化）都会向你确认，审批展示完整源码；" +
      "workspace-write 不是操作系统沙箱，脚本以当前用户权限执行，需要真正隔离请用 HARNESS_SANDBOX=wsl2。",
    parameters: toJSONSchema(runScriptSchema),
    parallel: false, // exclusive: may write files, serialize with other writes
    category: "execute",
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const a = runScriptSchema.parse(args);
      if (ctx.signal.aborted) return { content: "[运行已取消]", isError: true };
      const isPy = a.language === "py";

      // ADR 0041: a regex blacklist cannot reliably vet arbitrary generated
      // code (`f['rm'+'Sync'](...)`, `importlib`, ...). Every script now goes
      // through approval; the scan only decorates the prompt and decides
      // whether read-only mode hard-denies it.
      // Read-only check FIRST: asking the user to approve a script
      // that will then be refused anyway trains blind approval.
      if (ctx.permissionMode === "read-only") {
        return {
          content: "[sandbox: read-only 模式禁止运行脚本]",
          isError: true,
        };
      }
      const dangerHit = DANGEROUS.test(a.code);
      // Audit H4: show the WHOLE script in the approval prompt. The old
      // head+tail preview hid the middle, which is exactly where a payload
      // could sit while the user approved based on the visible ends.
      const shown = a.code;
      const lang = isPy ? "python" : "node";
      const { createHash } = await import("node:crypto");
      const digest = createHash("sha256")
        .update(a.code)
        .update("\0")
        .update(a.args ?? "")
        .digest("hex")
        .slice(0, 16);
      const guiHit = guiLauncherHit(a.code);
      // Full Access means the user already opted out of prompts
      // (bash classify and the browser gate both honor it) — honor
      // it here too, EXCEPT the GUI-launcher soft gate: like bash,
      // a viewer-launching script still confirms once so windows
      // don't pop unasked.
      if (ctx.permissionMode !== "danger-full-access" || guiHit) {
        // Audit H4: EVERY script is bound to a digest of language + exact
        // source + args. A remembered approval never covers any other script
        // or different arguments, regardless of the danger scan.
        const scope = `script:${lang}:${digest}`;
        const ans = await ctx.askApproval(
          `运行${isPy ? "Python" : "Node"} 脚本（${a.code.length} 字符${dangerHit ? "，含危险操作特征" : ""}${guiHit ? "，会调起外部浏览器/查看器（只是看图请改用内置浏览器后台查看）" : ""}）：\n${shown}`,
          { scope },
        );
        const accepted =
          ans.decision === "accept" || ans.decision === "accept_session";
        if (!accepted) return refusalResult(ans, "此脚本的运行");
      }

      // Audit H4: stage the script in a fresh private temp directory outside
      // the workspace (no `python json.py` sibling shadowing, no model-writable
      // `.harness/scripts`), and remove it on every exit path.
      let dir: string;
      let file: string;
      try {
        dir = mkdtempSync(join(tmpdir(), "witness-run-"));
        file = join(
          dir,
          `${isPy ? "script" : "script"}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${isPy ? "py" : "cjs"}`,
        );
        writeFileSync(file, a.code, { encoding: "utf8", mode: 0o600 });
      } catch (e) {
        return {
          content: `运行脚本失败：无法创建临时脚本（${String((e as Error)?.message ?? e)}）`,
          isError: true,
        };
      }

      const cwd = ctx.cwd;
      const timeout = cfg.toolTimeoutMs;
      const isWin = process.platform === "win32";
      // Node (harness runtime) is always present. Python: prefer `python` on
      // Windows (venvs / Anaconda ship python.exe but often no `py` launcher);
      // on ENOENT retry once with `py`. POSIX uses python3. `-I` isolates from
      // PYTHONPATH/user site and does not add the script directory to sys.path.
      const prog = isPy ? (isWin ? "python" : "python3") : process.execPath;
      const pyFallback = isPy && isWin ? "py" : null;
      // Honor `args`: the model may pass CLI arguments the script reads via
      // process.argv / sys.argv. Quote-aware parsing preserves strings with spaces.
      const progArgs = isPy ? ["-I", file] : [file];
      if (a.args?.trim()) progArgs.push(...parseCliArgs(a.args.trim()));

      return new Promise((resolve) => {
        // PTC scripts are ephemeral: remove the temp file on EVERY exit path
        // (success / error / timeout / spawn failure) so .harness/scripts never
        // accumulates stale code. Best-effort, never affects the result.
        let removed = false;
        const cleanup = (): void => {
          if (removed) return;
          removed = true;
          try {
            // On Windows the just-exited child can briefly hold a handle to
            // the script; retry synchronously so callers never observe a
            // leftover witness-run-* directory (audit H4).
            rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
          } catch {
            /* best-effort */
          }
        };
        let child = spawn(prog, progArgs, {
          cwd,
          timeout,
          signal: ctx.signal,
          // A model-generated script must NOT inherit API keys / tokens that
          // dotenv injected into process.env. Deny-list keeps toolchains intact.
          env: cleanChildEnv({ PYTHONIOENCODING: "utf-8" }),
          stdio: ["ignore", "pipe", "pipe"],
          detached: !isWin,
        });
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        const MAX_OUTPUT_BYTES = Math.max(1, cfg.bashMaxChars) * 4;
        let outBytes = 0;
        let errBytes = 0;
        let outputTruncated = false;
        const decode = (chunks: Buffer[]): string => {
          if (!chunks.length) return "";
          const buf = Buffer.concat(chunks);
          return isWin ? decodeWindowsOutput(buf) : buf.toString("utf8");
        };
        let killed = false;
        let settled = false;
        let timer: NodeJS.Timeout | undefined;

        const wire = (c: typeof child, allowFallback: boolean): void => {
          c.stdout?.on("data", (d: Buffer) => {
            if (outBytes < MAX_OUTPUT_BYTES) {
              outChunks.push(d);
              outBytes += d.length;
            } else outputTruncated = true;
          });
          c.stderr?.on("data", (d: Buffer) => {
            if (errBytes < MAX_OUTPUT_BYTES) {
              errChunks.push(d);
              errBytes += d.length;
            } else outputTruncated = true;
          });
          c.on("error", (err: NodeJS.ErrnoException) => {
            if (settled) return;
            if (allowFallback && pyFallback && err.code === "ENOENT") {
              // Interpreter not on PATH -> retry once with the fallback binary.
              outChunks.length = 0;
              errChunks.length = 0;
              child = spawn(pyFallback, progArgs, {
                cwd,
                timeout,
                signal: ctx.signal,
                env: cleanChildEnv({ PYTHONIOENCODING: "utf-8" }),
                stdio: ["ignore", "pipe", "pipe"],
                detached: !isWin,
              });
              wire(child, false);
              return;
            }
            settled = true;
            if (timer) clearTimeout(timer);
            cleanup();
            const out = redactSecrets(
              `$ run_script(${a.language})\n--- error ---\n${err.message}\n[exit code: null]`,
            );
            resolve(finalizeResult(out, cfg, true, "run_script"));
          });
          c.on("close", (code, signal) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            cleanup();
            const stdout = decode(outChunks);
            const stderr = decode(errChunks);
            const out = redactSecrets(
              [
                `$ run_script(${a.language})`,
                stdout && `\n--- stdout ---\n${stdout}`,
                stderr && `\n--- stderr ---\n${stderr}`,
                killed && `\n--- error ---\n脚本超时（${timeout}ms），已终止`,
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
                ? finalizeResult(out, cfg, failed, "run_script", cfg.bashMaxChars)
                : { content: out, isError: failed || undefined },
            );
          });
        };

        timer = setTimeout(() => {
          killed = true;
          if (isWin && child.pid) {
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
            try {
              process.kill(-child.pid!, "SIGKILL");
            } catch {
              child.kill("SIGKILL");
            }
          }
          // Fallback: if `close` never fires after a forced kill, don't leak
          // the temp script forever.
          setTimeout(cleanup, 1000).unref();
        }, timeout);

        wire(child, pyFallback !== null);
      });
    },
  };
}
