import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { basename } from "node:path";
import type { IPty } from "node-pty";
import type { JsonLineWriter } from "./protocol.js";

/**
 * node-pty is a native CommonJS addon, so it can only be loaded through
 * `require` — this package is ESM, where the bare `require` identifier does
 * not exist. Routing through createRequire is what makes loading work both
 * under `tsx` (Electron dev) and under vitest.
 */
const nodeRequire = createRequire(import.meta.url);

/**
 * Load node-pty. Dev/vitest resolve the bare name from node_modules.
 * The packaged app cannot ship a literal `node_modules` directory:
 * electron-builder silently drops it from extraResources, so staging
 * places the package at `<serverRoot>/external/node-pty` and the bundle
 * (dist/server/cli.js, two levels below the server root) reaches it via
 * the relative path. The original bare-name error is rethrown when both
 * fail, preserving its require stack for diagnostics.
 */
function loadNodePty(): typeof import("node-pty") {
  try {
    return nodeRequire("node-pty") as typeof import("node-pty");
  } catch (bareErr) {
    try {
      return nodeRequire("../../external/node-pty") as typeof import("node-pty");
    } catch {
      throw bareErr;
    }
  }
}

export type TerminalOptions = {
  cwd?: string;
  cols?: number;
  rows?: number;
  shell?: string;
};

type Entry = {
  id: string;
  pty: IPty;
  buffer: string[];
  exited: boolean;
};

const MAX_BUFFERED_CHUNKS = 2000;

/**
 * Owns real PTY sessions for the desktop client.
 *
 * node-pty is a native module compiled against the process ABI, so this must
 * live in the harness server (plain Node), never in Electron's renderer.
 *
 * Output is streamed as notifications and also buffered so a late-attaching
 * client can replay recent history.
 */
export class TerminalService {
  private entries = new Map<string, Entry>();
  private writer: JsonLineWriter;

  constructor(writer: JsonLineWriter) {
    this.writer = writer;
  }

  create(opts: TerminalOptions = {}): { terminalId: string } {
    // Loaded lazily so a missing native build turns into a clear protocol
    // error instead of taking the whole server down at import time.
    const pty = loadNodePty();

    const isWindows = process.platform === "win32";
    // Client-supplied shells are allowlisted by basename — a terminal is a
    // local user tool, but a protocol peer must not spawn arbitrary binaries.
    const ALLOWED_SHELLS = new Set([
      "pwsh.exe",
      "powershell.exe",
      "cmd.exe",
      "bash.exe",
      "bash",
      "zsh",
      "fish",
    ]);
    const requested = opts.shell ? basename(opts.shell).toLowerCase() : undefined;
    const shell =
      (requested && ALLOWED_SHELLS.has(requested) ? opts.shell : undefined) ??
      process.env.HARNESS_TERMINAL_SHELL ??
      (isWindows ? "powershell.exe" : process.env.SHELL ?? "/bin/bash");

    const id = `term-${randomUUID().slice(0, 8)}`;

    const proc = pty.spawn(shell, [], {
      name: "xterm-256color",
      cols: opts.cols ?? 80,
      rows: opts.rows ?? 24,
      cwd: opts.cwd ?? process.cwd(),
      env: sanitizeEnv(process.env),
    });

    const entry: Entry = { id, pty: proc, buffer: [], exited: false };
    this.entries.set(id, entry);

    proc.onData((data) => {
      if (entry.exited) return;
      entry.buffer.push(data);
      if (entry.buffer.length > MAX_BUFFERED_CHUNKS) entry.buffer.shift();
      try {
        this.writer.notify("terminal/output", { terminalId: id, data });
      } catch {
        /* client went away */
      }
    });

    proc.onExit(({ exitCode }) => {
      entry.exited = true;
      try {
        this.writer.notify("terminal/exit", { terminalId: id, code: exitCode });
      } catch {
        /* client went away */
      }
    });

    return { terminalId: id };
  }

  write(terminalId: string, data: string): void {
    const entry = this.entries.get(terminalId);
    if (!entry || entry.exited) return;
    entry.pty.write(data);
  }

  resize(terminalId: string, cols: number, rows: number): void {
    const entry = this.entries.get(terminalId);
    if (!entry || entry.exited) return;
    try {
      entry.pty.resize(Math.max(2, cols), Math.max(1, rows));
    } catch {
      /* some platforms reject resize during startup */
    }
  }

  close(terminalId: string): void {
    const entry = this.entries.get(terminalId);
    if (!entry) return;
    entry.exited = true;
    try {
      entry.pty.kill();
    } catch {
      /* already gone */
    }
    this.entries.delete(terminalId);
  }

  /** Replay buffered output so a reconnecting client sees recent history. */
  replay(terminalId: string): string[] {
    return this.entries.get(terminalId)?.buffer ?? [];
  }

  closeAll(): void {
    for (const id of [...this.entries.keys()]) this.close(id);
  }
}

/**
 * Never hand the model's API keys to an interactive shell: a terminal is a
 * user-controlled surface and `env` is inherited by every command they type.
 */
function sanitizeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (/(_API_KEY|_TOKEN|_SECRET|^HARNESS_API_KEY$)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}
