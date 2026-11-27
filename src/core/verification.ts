import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./types.js";
import { cleanChildEnv } from "../tools/env.js";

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
export async function runVerificationCommand(
  cmd: string,
  cwd: string,
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<CommandResult> {
  const start = Date.now();
  if (!cmd.trim()) {
    return { ok: true, exitCode: 0, output: "", durationMs: 0 };
  }

  return new Promise<CommandResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;

    // Use clean child env so API keys aren't exposed to tests or build scripts
    const env = cleanChildEnv();

    const child = spawn(cmd, {
      cwd,
      shell: true,
      env,
      windowsHide: true,
      signal,
    });

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try {
        child.kill();
      } catch {}
      resolve({
        ok: false,
        exitCode: null,
        output: `[验证命令超时 (${timeoutMs}ms)]: ${cmd}\n${stdout}\n${stderr}`.trim(),
        durationMs: Date.now() - start,
      });
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 50_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 50_000) stderr += d.toString("utf8");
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
          return { verifyCommand, postEditCommand };
        }
      }

      // Check comment tag: <!-- witness: { ... } -->
      const cMatch = content.match(/<!--\s*witness:\s*({[\s\S]*?})\s*-->/);
      if (cMatch && cMatch[1]) {
        const parsed = JSON.parse(cMatch[1]);
        return {
          verifyCommand: parsed.verifyCommand ?? parsed.verify_command,
          postEditCommand: parsed.postEditCommand ?? parsed.post_edit_command,
        };
      }
    } catch {
      // Ignore parse errors, fall through
    }
  }
  return {};
}
