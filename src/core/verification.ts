import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./types.js";
import { cleanChildEnv } from "../tools/env.js";
import { decodeWindowsOutput } from "../tools/bash.js";

export type CommandResult = {
  ok: boolean;
  exitCode: number | null;
  output: string;
  durationMs: number;
};

/**
 * Run a verification command safely inside the workspace.
 * Uses clean child env (ADR 0012) to prevent credential leakage.
 */
export type VerificationOptions = {
  /** Where the command came from — project files are untrusted. ADR 0040. */
  source?: "project" | "env" | "explicit";
  /** Approval callback; when provided the command is only run after acceptance. */
  askApproval?: (
    reason: string,
    opts?: { scope?: string },
  ) => Promise<{ decision: string }>;
};

export async function runVerificationCommand(
  cmd: string,
  cwd: string,
  timeoutMs = 30_000,
  signal?: AbortSignal,
  opts: VerificationOptions = {},
): Promise<CommandResult> {
  const start = Date.now();
  if (!cmd.trim()) {
    return { ok: true, exitCode: 0, output: "", durationMs: 0 };
  }

  // SECURITY ADR 0040: a command discovered in a cloned repo's AGENTS.md is
  // untrusted project content. Refuse it unless the user explicitly opted in
  // via HARNESS_ALLOW_PROJECT_HOOKS=1 AND approved it interactively.
  if (opts.source === "project" && process.env.HARNESS_ALLOW_PROJECT_HOOKS !== "1") {
    return {
      ok: false,
      exitCode: 1,
      output: `[sandbox: 项目 hook 已被禁用] ${cmd}\n（项目 AGENTS.md 中的 verify_command 默认不执行；设置 HARNESS_ALLOW_PROJECT_HOOKS=1 并确认后方可启用）`,
      durationMs: 0,
    };
  }
  if (opts.askApproval) {
    try {
      // Scope = the exact command: "always allow" remembers only
      // this verification command, not every future hook by category.
      const ans = await opts.askApproval(`执行验证命令：${cmd}`, { scope: `verify:${cmd}` });
      if (ans.decision !== "accept" && ans.decision !== "accept_session") {
        return {
          ok: false,
          exitCode: 1,
          output: `[sandbox: 用户拒绝了验证命令 ${cmd}]`,
          durationMs: 0,
        };
      }
    } catch (e) {
      return { ok: false, exitCode: 1, output: `[验证审批失败]: ${(e as Error).message}`, durationMs: 0 };
    }
  }
  if (signal?.aborted) {
    return { ok: false, exitCode: null, output: "[验证已取消]", durationMs: Date.now() - start };
  }

  return new Promise<CommandResult>((resolve) => {
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    const MAX_BYTES = 100_000;
    let done = false;

    const env = cleanChildEnv();
    const isWin = process.platform === "win32";
    const child = spawn(cmd, {
      cwd,
      shell: true,
      env,
      windowsHide: true,
      signal,
    });

    const killTree = (): void => {
      if (isWin && child.pid) {
        try {
          spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            timeout: 5000,
            stdio: "ignore",
          });
          return;
        } catch { /* fall through */ }
      }
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
    };

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      killTree();
      const decode = (chunks: Buffer[]): string => {
        const buf = Buffer.concat(chunks);
        return isWin ? decodeWindowsOutput(buf) : buf.toString("utf8");
      };
      resolve({
        ok: false,
        exitCode: null,
        output: `[验证命令超时 (${timeoutMs}ms)]: ${cmd}\n${decode(outChunks)}\n${decode(errChunks)}`.trim(),
        durationMs: Date.now() - start,
      });
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (d: Buffer) => {
      if (outBytes < MAX_BYTES) { outChunks.push(d); outBytes += d.length; }
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (errBytes < MAX_BYTES) { errChunks.push(d); errBytes += d.length; }
    });

    child.on("error", (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        exitCode: 1,
        output: `[验证执行失败]: ${err.message}`.trim(),
        durationMs: Date.now() - start,
      });
    });

    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const decode = (chunks: Buffer[]): string => {
        const buf = Buffer.concat(chunks);
        return isWin ? decodeWindowsOutput(buf) : buf.toString("utf8");
      };
      const stdout = decode(outChunks);
      const stderr = decode(errChunks);
      const full = (stdout + (stderr ? `\n--- stderr ---\n${stderr}` : "")).trim();
      resolve({
        ok: code === 0,
        exitCode: code,
        output: full,
        durationMs: Date.now() - start,
      });
    });
  });
}

/**
 * Truncate long command outputs to keep the context clean (Head 30 lines + Tail 60 lines).
 */
export function formatDiagnosticOutput(raw: string, maxLines = 90): string {
  const lines = raw.split("\n");
  if (lines.length <= maxLines) return raw;

  const headCount = 30;
  const tailCount = maxLines - headCount;
  const head = lines.slice(0, headCount).join("\n");
  const tail = lines.slice(-tailCount).join("\n");
  const omitted = lines.length - headCount - tailCount;

  return `${head}\n\n[... 省略中间 ${omitted} 行无关键信息输出 ...]\n\n${tail}`;
}

/**
 * Extract verification settings from AGENTS.md / HARNESS.md frontmatter or comments if present.
 * Supports:
 *   ---
 *   verify_command: "pnpm test"
 *   post_edit_command: "pnpm tsc --noEmit"
 *   ---
 * or HTML comment: <!-- witness: { "verifyCommand": "pnpm test" } -->
 */
export function extractWorkspaceVerification(cwd: string): {
  verifyCommand?: string;
  postEditCommand?: string;
  /** Always "project" — these commands come from untrusted repo content. */
  source: "project";
} {
  const candidates = ["AGENTS.md", "HARNESS.md", "WITNESS.md"];
  for (const name of candidates) {
    const file = join(cwd, name);
    if (!existsSync(file)) continue;
    try {
      const content = readFileSync(file, "utf8");
      // Check YAML frontmatter: --- ... ---
      const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (fmMatch && fmMatch[1]) {
        const fm = fmMatch[1];
        let verifyCommand: string | undefined;
        let postEditCommand: string | undefined;

        const vMatch = fm.match(/^verify_command:\s*["']?([^"'\r\n]+)["']?/m);
        if (vMatch) verifyCommand = vMatch[1]?.trim();

        const pMatch = fm.match(/^post_edit_command:\s*["']?([^"'\r\n]+)["']?/m);
        if (pMatch) postEditCommand = pMatch[1]?.trim();

        if (verifyCommand || postEditCommand) {
          return { verifyCommand, postEditCommand, source: "project" as const };
        }
      }

      // Check comment tag: <!-- witness: { ... } -->
      const cMatch = content.match(/<!--\s*witness:\s*({[\s\S]*?})\s*-->/);
      if (cMatch && cMatch[1]) {
        const parsed = JSON.parse(cMatch[1]);
        return {
          verifyCommand: parsed.verifyCommand ?? parsed.verify_command,
          postEditCommand: parsed.postEditCommand ?? parsed.post_edit_command,
          source: "project" as const,
        };
      }
    } catch {
      // Ignore parse errors, fall through
    }
  }
  return { source: "project" };
}
