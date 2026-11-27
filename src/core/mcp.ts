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
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ToolDef, ToolContext, ToolResult, Config } from "./types.js";
import { cleanChildEnv } from "../tools/env.js";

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

  /** Read MCP config and connect to all servers. Returns status for each. */
  async connectAll(): Promise<McpStatus[]> {
    this.statuses = [];
    const configFile = join(this.cfg.workspaceRoot, ".harness", "mcp.json");
    if (!existsSync(configFile)) return this.statuses;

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
    const child = spawn(cmd, server.args ?? [], {
      stdio: ["pipe", "pipe", "pipe"],
      env: cleanChildEnv(server.env),
      shell: process.platform === "win32",
    });
    this.processes.set(server.name, child);

    // Handle spawn errors (e.g. command not found)
    await new Promise<void>((resolve, reject) => {
      child.on("error", (err) =>
        reject(new Error(`Cannot spawn ${cmd}: ${err.message}`)),
      );
      child.on("spawn", () => resolve());
    });

    let buffer = "";
    child.stdout?.on("data", (data: Buffer) => {
      buffer += data.toString();
      // Parse JSON-RPC messages (newline-delimited)
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as JsonRpcResponse;
          if (msg.id !== undefined && this.pending.has(msg.id as number)) {
            const p = this.pending.get(msg.id as number)!;
            this.pending.delete(msg.id as number);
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

  private sendRequest(
    server: string,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const id = ++this.requestIds;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const msg = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      this.processes.get(server)?.stdin?.write(msg);
      // ADR 0028: was a hardcoded 10s. A real MCP server (crawler, DB query,
      // heavy tool) routinely needs longer, and the request was being guillotined
      // mid-flight. Configurable via env, defaulting to a much saner 60s.
      const timeoutMs = mcpTimeoutMs();
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(
            new Error(`MCP ${server} ${method} timeout after ${timeoutMs}ms`),
          );
        }
      }, timeoutMs).unref();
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
    const fullName = `${sanitizeMcpName(serverName)}__${sanitizeMcpName(mcpTool.name)}`;
    const def: ToolDef = {
      name: fullName,
      label: mcpTool.name,
      description: mcpTool.description ?? `MCP tool from ${serverName}`,
      parameters: mcpTool.inputSchema,
      parallel: true,
      category: "read",
      execute: async (
        _args: unknown,
        ctx: ToolContext,
      ): Promise<ToolResult> => {
        try {
          const result = (await this.sendRequest(serverName, "tools/call", {
            name: mcpTool.name,
            arguments: _args,
          })) as { content?: { type: string; text?: string }[] };
          const text = (result.content ?? [])
            .map((c) => c.text ?? "")
            .join("\n");
          return { content: text || "(no output)" };
        } catch (e) {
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
