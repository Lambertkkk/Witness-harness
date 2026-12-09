/**
 * ADR 0029 — optional WSL2 execution channel.
 *
 * Running commands on the host means the only thing standing between a
 * hallucinated `rm -rf` and the user's files is `classifyCommand`, a regex set
 * that `node -e "require('fs').rmSync(...)"` walks straight through. WSL2 gives
 * a real Linux boundary for the same tool interface.
 *
 * This module only handles TRANSPORT. It is opt-in (HARNESS_SANDBOX=wsl2) and
 * degrades to the host shell when WSL is absent, because silently failing to run
 * any command would be worse than running it unconfined.
 */
import { spawn, spawnSync } from "node:child_process";
import { cleanChildEnv } from "./env.js";

export type SandboxMode = "host" | "wsl2";

export type WslInfo = {
  available: boolean;
  /** Default distribution name, if WSL is usable. */
  distro?: string;
  /** Why it is unavailable, for an honest startup message. */
  reason?: string;
};

/** Cached probe result: `wsl.exe -l` is slow and must not run per command. */
let cached: WslInfo | undefined;

/**
 * Detect whether WSL2 can actually run commands.
 *
 * `wsl -l -q` prints UTF-16LE, and exits non-zero when no distro is installed,
 * so both the encoding and the status have to be handled.
 */
export function detectWsl(force = false): WslInfo {
  if (cached && !force) return cached;
  cached = probeWsl();
  return cached;
}

function probeWsl(): WslInfo {
  if (process.platform !== "win32") {
    return { available: false, reason: "非 Windows 平台" };
  }
  const r = spawnSync("wsl.exe", ["-l", "-q"], {
    windowsHide: true,
    timeout: 10_000,
  });
  if (r.error || r.status !== 0) {
    return { available: false, reason: "WSL 未安装（wsl --install 需要重启）" };
  }
  // Output is UTF-16LE with embedded NULs; strip them before splitting.
  const raw = (r.stdout ?? Buffer.alloc(0))
    .toString("utf16le")
    .replace(/\0/g, "")
    .trim();
  const first = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)[0];
  if (!first) {
    return { available: false, reason: "WSL 已安装但没有可用的发行版" };
  }
  return { available: true, distro: first };
}

/**
 * Translate a Windows path to its WSL mount path.
 * `C:\Users\me\proj` -> `/mnt/c/Users/me/proj`. Already-POSIX paths pass through.
 */
export function toWslPath(p: string): string {
  if (p.startsWith("/")) return p;
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  if (!m) return p.replace(/\\/g, "/");
  return `/mnt/${m[1]!.toLowerCase()}/${m[2]!.replace(/\\/g, "/")}`;
}

/** Map the host permission mode onto a WSL working directory. */
export function wslCommand(
  command: string,
  opts: { cwd: string; distro?: string },
): { file: string; args: string[] } {
  const args = [
    ...(opts.distro ? ["-d", opts.distro] : []),
    "--cd",
    toWslPath(opts.cwd),
    "--exec",
    "bash",
    "-lc",
    command,
  ];
  return { file: "wsl.exe", args };
}

export type WslRunResult = {
  stdout: string;
  stderr: string;
  code: number | null;
};

/** Run one command inside WSL2 and collect its output. */
export function runInWsl(
  command: string,
  opts: {
    cwd: string;
    distro?: string;
    timeoutMs?: number;
    /** ADR 0031: abort support — without it a Ctrl+C or a cancelled approval
     *  left the command running until the full timeout elapsed. */
    signal?: AbortSignal;
  },
): Promise<WslRunResult> {
  const { file, args } = wslCommand(command, opts);
  return new Promise((resolve) => {
    if (opts.signal?.aborted) {
      resolve({ stdout: "", stderr: "aborted", code: null });
      return;
    }
    const child = spawn(file, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      // ADR 0040: without this the WSL child inherits every API key from
      // process.env — the exact leak cleanChildEnv was written to prevent.
      env: cleanChildEnv({}),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => err.push(d));

    let settled = false;
    const finish = (r: WslRunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(r);
    };
    // Killing wsl.exe only terminates the Windows-side client; the Linux process
    // keeps running as an orphan. Ask WSL to kill the process group too.
    const killTree = (): void => {
      try {
        spawnSync(
          "wsl.exe",
          [
            ...(opts.distro ? ["-d", opts.distro] : []),
            "--exec",
            "pkill",
            "-9",
            "-f",
            command.slice(0, 120),
          ],
          { windowsHide: true, stdio: "ignore", timeout: 5000, env: cleanChildEnv({}) },
        );
      } catch {
        /* best effort */
      }
      child.kill("SIGTERM");
    };
    const onAbort = (): void => killTree();

    const timer = setTimeout(() => {
      killTree();
      finish({
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: `${Buffer.concat(err).toString("utf8")}\n[timeout ${opts.timeoutMs ?? 120_000}ms]`,
        code: null,
      });
    }, opts.timeoutMs ?? 120_000);
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (e) => {
      finish({ stdout: "", stderr: e.message, code: null });
    });
    child.on("close", (code) => {
      finish({
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        code,
      });
    });
  });
}
