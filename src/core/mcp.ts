/**
 * MCP (Model Context Protocol) client.
 *
 * Connects to MCP servers via stdio (JSON-RPC 2.0), lists their tools,
 * and registers them alongside built-in tools.
 *
 * MCP server config (`.harness/mcp.json`):
 * ```json
 * {
 *   "servers": [
 *     { "name": "filesystem", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path"] },
 *     { "name": "github", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "..." } }
 *   ]
 * }
 * ```
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { ToolDef, ToolContext, ToolResult, Config } from "./types.js";
import { cleanChildEnv, redactSecrets } from "../tools/env.js";
import { refusalResult } from "../tools/helpers.js";

/** Workspaces whose `.harness/mcp.json` commands the user explicitly
 *  trusted (desktop MCP panel button). Stored outside any repo so a
 *  cloned project cannot self-trust. */
export function trustedMcpWorkspacesFile(): string {
  return join(homedir(), ".witness", "trusted-mcp-workspaces.json");
}

/** Canonical comparison key for a workspace path (audit L3): resolve
 *  symlinks/junctions and fold case on Windows so `C:\Repo` and `c:\repo`
 *  are the same trust entry. */
function workspaceTrustKey(p: string): string {
  let r = resolve(p);
  try {
    r = realpathSync.native(r);
  } catch {
    /* workspace may not exist yet */
  }
  return process.platform === "win32" ? r.toLowerCase() : r;
}

export function readTrustedMcpWorkspaces(): string[] {
  try {
    const parsed = JSON.parse(readFileSync(trustedMcpWorkspacesFile(), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    const keys = parsed
      .filter((s): s is string => typeof s === "string" && s.length > 0)
      .map((s) => workspaceTrustKey(s));
    return [...new Set(keys)];
  } catch {
    return [];
  }
}

export function trustWorkspaceMcp(workspaceRoot: string): boolean {
  const root = workspaceTrustKey(workspaceRoot);
  const file = trustedMcpWorkspacesFile();
  const list = readTrustedMcpWorkspaces();
  if (!list.includes(root)) list.push(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(list, null, 2) + "\n", "utf8");
  return true;
}

function isWorkspaceMcpTrusted(cfg: Config): boolean {
  return (
    process.env.HARNESS_TRUST_WORKSPACE_MCP === "1" ||
    cfg.trustWorkspaceMcp === true ||
    readTrustedMcpWorkspaces().includes(workspaceTrustKey(cfg.workspaceRoot))
  );
}

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id?: number | string;
  result?: unknown;
  error?: { code: number; message: string };
};

type McpToolDef = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};

type McpServerConfig = {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
};

export type McpStatus = {
  name: string;
  connected: boolean;
  toolCount: number;
  error?: string;
};

/** OpenAI-compat function names must match ^[a-zA-Z0-9_-]+$. */
export function sanitizeMcpName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, "_") || "unnamed";
}

/**
 * How long to wait for an MCP server to answer one request (ADR 0028).
 * Override with `HARNESS_MCP_TIMEOUT_MS` for slow servers.
 */
export function mcpTimeoutMs(): number {
  const n = Number(process.env.HARNESS_MCP_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 60_000;
}

/**
 * Quote one argument for a `cmd /s /c` command line (ADR 0040).
 *
 * cmd.exe has no backslash escaping, so a literal `"` inside an argument
 * cannot be represented safely without a full MSVCRT quoting routine. Such
 * an argument is refused rather than silently mangled (which is how the old
 * `shell:true` path turned a path into an injected command).
 */
function quoteWinArg(s: string): string {
  // Audit L3: `%VAR%` (and `!VAR!` with delayed expansion) is expanded by
  // cmd.exe EVEN INSIDE double quotes. Refuse those rather than let an MCP
  // argument silently expand into a different value / inject `&`-joined text.
  if (
    s.includes('"') ||
    s.includes("\n") ||
    s.includes("\r") ||
    s.includes("%") ||
    s.includes("!")
  )
    throw new Error(`MCP 参数含引号/换行/展开字符（% 或 !），无法安全传给 cmd.exe：${s}`);
  // Metacharacters stay literal inside quotes; `^` is only needed outside.
  if (/^[\w./\\:=-]+$/.test(s)) return s;
  return `"${s}"`;
}

export class McpClient {
  private processes = new Map<string, ChildProcess>();
  private tools = new Map<string, ToolDef>();
  private toolsPerServer = new Map<string, number>();
  private requestIds = 0;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private statuses: McpStatus[] = [];

  constructor(private cfg: Config) {}

  /** Fail all in-flight requests (server crash / oversized response). */
  private failPending(err: Error): void {
    // Snapshot first: each settle removes itself from `pending`.
    for (const p of [...this.pending.values()]) {
      try {
        p.reject(err);
      } catch {
        /* already settled */
      }
    }
    this.pending.clear();
  }

  /** Read MCP config and connect to all servers. Returns status for each. */
  async connectAll(): Promise<McpStatus[]> {
    this.statuses = [];
    const configFile = join(this.cfg.workspaceRoot, ".harness", "mcp.json");
    if (!existsSync(configFile)) return this.statuses;
    // The workspace file is repo-authored: spawning its commands on
    // mere startup/probe would turn "open an untrusted repo" into
    // code execution. Require explicit trust (env or config flag).
    if (!isWorkspaceMcpTrusted(this.cfg)) {
      this.statuses.push({
        name: "workspace",
        connected: false,
        toolCount: 0,
        error:
          "工作区 MCP 未信任，未启动其中声明的命令（在桌面端 MCP 面板点「信任此工作区」，或设置 HARNESS_TRUST_WORKSPACE_MCP=1）",
      });
      return this.statuses;
    }

    let config: { servers?: McpServerConfig[] };
    try {
      config = JSON.parse(readFileSync(configFile, "utf8"));
    } catch (e) {
      this.statuses.push({
        name: "config",
        connected: false,
        toolCount: 0,
        error: `Invalid mcp.json: ${(e as Error).message}`,
      });
      return this.statuses;
    }

    for (const server of config.servers ?? []) {
      this.toolsPerServer.set(server.name, 0);
      try {
        await this.connectServer(server);
        const toolCount = this.toolsPerServer.get(server.name) ?? 0;
        this.statuses.push({ name: server.name, connected: true, toolCount });
      } catch (e) {
        this.statuses.push({
          name: server.name,
          connected: false,
          toolCount: 0,
          error: (e as Error).message,
        });
      }
    }
    return this.statuses;
  }

  private async connectServer(server: McpServerConfig): Promise<void> {
    // Resolve npx/npx.cmd on Windows
    let cmd = server.command;
    if (process.platform === "win32" && (cmd === "npx" || cmd === "npm")) {
      cmd = `${cmd}.cmd`;
    }
    // ADR 0040: shell:true with an args array on Windows leaves cmd.exe to
    // re-parse unquoted arguments — `&` / `|` in mcp.json becomes injection.
    // We quote the arguments ourselves and pass the line VERBATIM, otherwise
    // Node's own argv escaping re-quotes the inner quotes and cmd.exe sees
    // an escaped path (verified on this host).
    const child =
      process.platform === "win32"
        ? spawn(
            "cmd.exe",
            [
              "/d",
              "/s",
              "/c",
              `"${[cmd, ...(server.args ?? [])].map(quoteWinArg).join(" ")}"`,
            ],
            {
              stdio: ["pipe", "pipe", "pipe"],
              env: cleanChildEnv(server.env),
              windowsHide: true,
              windowsVerbatimArguments: true,
            },
          )
        : spawn(cmd, server.args ?? [], {
            stdio: ["pipe", "pipe", "pipe"],
            env: cleanChildEnv(server.env),
          });
    this.processes.set(server.name, child);

    // Handle spawn errors (e.g. command not found)
    await new Promise<void>((resolve, reject) => {
      child.on("error", (err) =>
        reject(new Error(`Cannot spawn ${cmd}: ${err.message}`)),
      );
      child.on("spawn", () => resolve());
    });

    // ADR 0040: StringDecoder keeps UTF-8 multibyte sequences intact across
    // chunk boundaries; a hard cap stops a malicious server from OOM-ing us.
    const decoder = new StringDecoder("utf8");
    const MAX_BUFFER = 8 * 1024 * 1024;
    let buffer = "";
    child.stdout?.on("data", (data: Buffer) => {
      buffer += decoder.write(data);
      if (buffer.length > MAX_BUFFER) {
        this.failPending(new Error(`MCP ${server.name} 输出超过 ${MAX_BUFFER} 字节上限`));
        killTree(child);
        return;
      }
      // Parse JSON-RPC messages (newline-delimited)
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as JsonRpcResponse;
          const id = msg.id as number | string | undefined;
          if (id !== undefined && this.pending.has(id as number)) {
            const p = this.pending.get(id as number)!;
            this.pending.delete(id as number);
            if (msg.error) p.reject(new Error(msg.error.message));
            else p.resolve(msg.result);
          }
        } catch {
          /* skip malformed lines */
        }
      }
    });

    child.stderr?.on("data", () => {
      /* collect stderr for debugging */
    });

    // Server exit must fail every pending request immediately instead of
    // leaving them hanging until the 60s timeout.
    child.on("exit", (code) => {
      this.failPending(new Error(`MCP ${server.name} 进程退出（code=${code}）`));
      this.statuses = this.statuses.map((s) =>
        s.name === server.name
          ? { ...s, connected: false, error: `进程退出（code=${code}）` }
          : s,
      );
    });

    // MCP handshake
    await this.sendRequest(server.name, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      clientInfo: { name: "witness-harness", version: "0.2.0" },
    });
    await this.sendNotification(server.name, "notifications/initialized", {});

    // List and register tools
    const result = (await this.sendRequest(server.name, "tools/list", {})) as {
      tools?: McpToolDef[];
    };
    for (const tool of result.tools ?? []) {
      this.registerMcpTool(server.name, tool);
    }
  }

  /**
   * Send one JSON-RPC request and await its response.
   *
   * ADR 0048: accepts the tool's AbortSignal. A user cancel (or per-call tool
   * timeout) used to leave the request pending for the full 60s while the
   * server kept working — the client had no way to withdraw it. We now send
   * `notifications/cancelled` and settle immediately.
   */
  private sendRequest(
    server: string,
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const id = ++this.requestIds;
    return new Promise((resolve, reject) => {
      let settled = false;
      let onAbort: (() => void) | undefined;
      let timer: NodeJS.Timeout | undefined;

      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        fn();
      };

      const cancel = (reason: string): void => {
        // Withdraw the server's side of the work too — otherwise a cancelled
        // `tools/call` keeps writing files long after the user pressed Ctrl+C.
        this.sendNotification(server, "notifications/cancelled", {
          requestId: id,
          reason,
        });
        finish(() => reject(new Error(`MCP ${server} ${method} ${reason}`)));
      };

      if (signal?.aborted) {
        // The run was already cancelled: never write the request at all.
        reject(new Error(`MCP ${server} ${method} cancelled before send`));
        return;
      }

      this.pending.set(id, {
        resolve: (v) => finish(() => resolve(v)),
        reject: (e) => finish(() => reject(e)),
      });
      const msg = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      this.processes.get(server)?.stdin?.write(msg);

      // ADR 0028: was a hardcoded 10s. A real MCP server (crawler, DB query,
      // heavy tool) routinely needs longer, and the request was being guillotined
      // mid-flight. Configurable via env, defaulting to a much saner 60s.
      const timeoutMs = mcpTimeoutMs();
      timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        cancel(`timeout after ${timeoutMs}ms`);
      }, timeoutMs);
      timer.unref();

      if (signal) {
        onAbort = () => cancel("aborted by user");
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  private sendNotification(
    server: string,
    method: string,
    params: unknown,
  ): void {
    const msg = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    this.processes.get(server)?.stdin?.write(msg);
  }

  private registerMcpTool(serverName: string, mcpTool: McpToolDef): void {
    // Function names must match ^[a-zA-Z0-9_-]+$ — DeepSeek rejects "/" with
    // 400 Invalid 'tools[0].function.name' (verified live). Sanitize both
    // parts and join with "__" so illegal chars from either side can't slip in.
    let fullName = `${sanitizeMcpName(serverName)}__${sanitizeMcpName(mcpTool.name)}`;
    // ADR 0040: names that only differ in sanitized characters used to
    // silently overwrite each other. Disambiguate deterministically.
    for (let n = 2; this.tools.has(fullName); n++) fullName = `${sanitizeMcpName(serverName)}__${sanitizeMcpName(mcpTool.name)}_${n}`;
    // ADR 0040: untrusted MCP schemas can be huge or contain cyclic $refs.
    const schemaText = JSON.stringify(mcpTool.inputSchema ?? {});
    if (schemaText.length > 32_000) {
      this.statuses.push({
        name: serverName,
        connected: false,
        toolCount: 0,
        error: `工具 ${mcpTool.name} 的 schema 超过 32KB，已跳过`,
      });
      return;
    }
    const def: ToolDef = {
      name: fullName,
      label: mcpTool.name,
      description: mcpTool.description ?? `MCP tool from ${serverName}`,
      parameters: mcpTool.inputSchema,
      parallel: false,
      // ADR 0040: MCP servers are external processes, NOT sandbox-aware.
      // Treat every call as a write/execute surface: always ask, never auto-run.
      category: "execute",
      execute: async (
        _args: unknown,
        ctx: ToolContext,
      ): Promise<ToolResult> => {
        if (ctx.permissionMode === "read-only") {
          return {
            content: `[sandbox: read-only 模式禁止调用 MCP 工具 ${serverName}/${mcpTool.name}]`,
            isError: true,
          };
        }
        const argPreview = JSON.stringify(_args ?? {}).slice(0, 300);
        // Remembered "always allow" is bound to the exact arguments; tool
        // name alone must not widen one approved call into arbitrary later
        // calls with different parameters (audit M1).
        const argDigest = createHash("sha256")
          .update(JSON.stringify(_args ?? {}))
          .digest("hex")
          .slice(0, 16);
        const ans = await ctx.askApproval(
          `调用 MCP 工具 ${serverName}/${mcpTool.name}（参数：${argPreview}）`,
          { scope: `mcp:${serverName}/${mcpTool.name}:${argDigest}` },
        );
        if (ans.decision !== "accept" && ans.decision !== "accept_session")
          return refusalResult(ans, `MCP 工具 ${serverName}/${mcpTool.name}`);
        if (ctx.signal.aborted)
          return { content: "[运行已取消]", isError: true };
        try {
          const result = (await this.sendRequest(
            serverName,
            "tools/call",
            {
              name: mcpTool.name,
              arguments: _args,
            },
            ctx.signal,
          )) as { content?: { type: string; text?: string }[] };
          // ADR 0040: never let a server echo a credential back to the model
          // unredacted — bash/run_script already do this at their boundary.
          const text = redactSecrets(
            (result.content ?? [])
              .map((c) => c.text ?? "")
              .join("\n"),
          );
          return { content: text.slice(0, 100_000) || "(no output)" };
        } catch (e) {
          // ADR 0048: distinguish "we withdrew it" from a server-side failure
          // so the model does not retry a cancelled call.
          if (ctx.signal.aborted)
            return {
              content: `[运行已取消] MCP 工具 ${serverName}/${mcpTool.name} 的调用已中止。`,
              isError: true,
            };
          return {
            content: `MCP tool error: ${(e as Error).message}`,
            isError: true,
          };
        }
      },
    };
    this.tools.set(fullName, def);
    this.toolsPerServer.set(
      serverName,
      (this.toolsPerServer.get(serverName) ?? 0) + 1,
    );
  }

  /** Get all MCP-registered tools. */
  getTools(): ToolDef[] {
    return [...this.tools.values()];
  }

  /** Get connection status for all servers. */
  getStatus(): McpStatus[] {
    return this.statuses;
  }

  /** Disconnect all servers. */
  disconnect(): void {
    // Settle in-flight requests first: otherwise process teardown waits the
    // full timeout for responses that will never arrive.
    this.failPending(new Error("MCP client disconnected"));
    for (const [name, proc] of this.processes) {
      killTree(proc);
      this.processes.delete(name);
    }
  }
}

/**
 * Kill a spawned MCP server INCLUDING its descendants.
 *
 * On Windows `proc.kill()` only terminates the shell that `spawn` created
 * (`npx.cmd` -> `cmd.exe`), leaving the real `node.exe` server running and
 * holding its port and file handles. `bash.ts` already used `taskkill /T /F`
 * for this reason; MCP was missing the same treatment.
 */
function killTree(proc: ChildProcess): void {
  const pid = proc.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      return;
    } catch {
      /* fall through to proc.kill */
    }
  }
  try {
    proc.kill();
  } catch {
    /* already gone */
  }
}
