import { randomUUID } from "node:crypto";
import { loadConfig } from "../core/config.js";
import type { Config, PermissionMode } from "../core/types.js";
import {
  isRequest,
  JsonLineWriter,
  RpcError,
  JSONRPC_ERRORS,
  type RpcId,
  type RpcMessage,
  type RpcRequest,
} from "./protocol.js";
import { Session } from "../core/session.js";
import { LiveSession } from "./live-session.js";
import { workspaceDiff } from "./diff-service.js";
import { TerminalService } from "./terminal-service.js";
import { listWorkspaceFiles, searchWorkspaceFiles } from "./file-search.js";
import { execFile } from "node:child_process";

const PROTOCOL_VERSION = 1;

/** Client permission ids → harness permission modes. */
const PERMISSION_MAP: Record<string, PermissionMode> = {
  chat: "read-only",
  agent: "workspace-write",
  full: "danger-full-access",
};

/** The server side of a small ACP-shaped protocol. */
export class AcpAdapter {
  private sessions = new Map<string, LiveSession>();
  private initialized = false;
  private writer: JsonLineWriter;
  private terminals: TerminalService;

  constructor(
    writer: JsonLineWriter,
    private configOverrides: Partial<Config> = {},
  ) {
    this.writer = writer;
    this.terminals = new TerminalService(writer);
  }

  async handle(msg: RpcMessage): Promise<void> {
    if (!isRequest(msg)) {
      // Responses to our server requests (approvals) are handled here too.
      if ("result" in (msg as object) || "error" in (msg as object)) {
        this.handleResponse(msg as { id: RpcId; result?: unknown });
        return;
      }
      return;
    }
    const req = msg as RpcRequest<Record<string, unknown>>;
    try {
      const result = await this.dispatch(req);
      this.writer.respond(req.id, result ?? {});
    } catch (e) {
      if (e instanceof RpcError) {
        this.writer.fail(req.id, e.code, e.message, e.data);
      } else {
        this.writer.fail(
          req.id,
          JSONRPC_ERRORS.INTERNAL_ERROR,
          (e as Error).message ?? String(e),
        );
      }
    }
  }

  private handleResponse(msg: { id: RpcId; result?: unknown }): void {
    const id = String(msg.id);
    if (!id.startsWith("approval-")) return;
    const r = (msg.result ?? {}) as { decision?: string; feedback?: string };
    const decision = r.decision;
    if (
      decision !== "accept" &&
      decision !== "decline" &&
      decision !== "accept_session" &&
      decision !== "cancel"
    ) {
      return;
    }
    // The approval id is globally unique, so route it to the one session that
    // owns it instead of probing every session in turn.
    for (const s of this.sessions.values()) {
      if (s.ownsApproval(id)) {
        s.resolveApproval(id, { decision, feedback: r.feedback });
        return;
      }
    }
  }

  private requireInit(): void {
    if (!this.initialized) {
      throw new RpcError(JSONRPC_ERRORS.INVALID_REQUEST, "not initialized");
    }
  }

  private async dispatch(req: RpcRequest<Record<string, unknown>>): Promise<unknown> {
    const p = req.params ?? {};
    switch (req.method) {
      case "initialize": {
        this.initialized = true;
        return {
          protocolVersion: PROTOCOL_VERSION,
          serverInfo: { name: "witness-harness-server", version: "0.2.0" },
          capabilities: {
            session: { list: true, resume: true, fork: true },
            witness: { diff: true, undo: true, plan: true },
            terminal: { pty: true },
          },
        };
      }
      case "initialized":
        return {};
      case "session/new": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const session = new LiveSession({ cfg, writer: this.writer });
        // Honor a client model/provider selection at creation time too.
        session.applyModelSelection({
          model: typeof p.model === "string" ? p.model : undefined,
          provider: typeof p.provider === "string" ? p.provider : undefined,
          apiKey: typeof p.apiKey === "string" && p.apiKey ? p.apiKey : undefined,
          baseURL: typeof p.baseURL === "string" && p.baseURL ? p.baseURL : undefined,
          reasoningEffort:
            typeof p.reasoningEffort === "string" ? p.reasoningEffort : undefined,
        });
        this.sessions.set(session.id, session);
        return {
          sessionId: session.id,
          cwd: cfg.cwd,
          model: session.summary().model,
        };
      }
      case "session/resume": {
        this.requireInit();
        const id = String(p.sessionId ?? p.id ?? "");
        if (!id) throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId required");
        const cfg = loadConfig(this.configOverrides);
        const session = new LiveSession({ cfg, writer: this.writer, sessionId: id });
        this.sessions.set(session.id, session);
        // Replay derived history so the client can render the resumed
        // conversation without a separate history RPC.
        session.replayHistory();
        return { sessionId: session.id };
      }
      case "session/list": {
        this.requireInit();
        const live = [...this.sessions.values()].map((s) => s.summary());
        const liveIds = new Set(live.map((s) => s.id));
        let persisted: Array<Record<string, unknown>> = [];
        try {
          const cfg = loadConfig(this.configOverrides);
          persisted = Session.listDetailed(cfg)
            .filter((s) => !liveIds.has(s.id))
            .map((s) => ({
              id: s.id,
              cwd: cfg.cwd,
              model: s.model,
              provider: s.provider,
              running: false,
              persisted: true,
              title: s.title,
              firstPrompt: s.firstPrompt,
              createdAt: s.createdAt,
              updatedAt: s.updatedAt,
              turnCount: s.turnCount,
            }));
        } catch {
          persisted = [];
        }
        return { sessions: [...live, ...persisted] };
      }
      case "session/prompt": {
        this.requireInit();
        const session = this.getSession(p);
        const text = typeof p.text === "string" ? p.text : String(p.prompt ?? "");
        if (!text.trim()) {
          throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "text required");
        }
        const attachments = Array.isArray(p.attachments)
          ? (p.attachments as never[])
          : undefined;
        // Per-prompt model/provider/key/endpoint/reasoning selection.
        session.applyModelSelection({
          model: typeof p.model === "string" ? p.model : undefined,
          provider: typeof p.provider === "string" ? p.provider : undefined,
          apiKey: typeof p.apiKey === "string" && p.apiKey ? p.apiKey : undefined,
          baseURL: typeof p.baseURL === "string" && p.baseURL ? p.baseURL : undefined,
          reasoningEffort:
            typeof p.reasoningEffort === "string" ? p.reasoningEffort : undefined,
        });
        if (typeof p.permission === "string") {
          const perm = PERMISSION_MAP[p.permission];
          if (perm) session.setPermission(perm);
        }
        // Fire-and-forget: prompt acceptance is returned immediately; the
        // actual work streams via session/update notifications, matching ACP v2.
        void session.prompt(text, attachments).catch((e) => {
          this.writer.notify("error", {
            sessionId: session.id,
            message: (e as Error).message ?? String(e),
          });
        });
        return { accepted: true };
      }
      case "session/steer": {
        this.requireInit();
        const session = this.getSession(p);
        session.steer(String(p.text ?? ""));
        return {};
      }
      case "session/cancel": {
        this.requireInit();
        const session = this.getSession(p);
        session.cancel();
        return {};
      }
      case "witness/diff/list": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        return { files: workspaceDiff(cfg) };
      }
      case "witness/files/list": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const root = typeof p.cwd === "string" && p.cwd ? p.cwd : cfg.workspaceRoot;
        return { files: listWorkspaceFiles(root) };
      }
      case "witness/git/branch": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const root = typeof p.cwd === "string" && p.cwd ? p.cwd : cfg.workspaceRoot;
        const branch = await new Promise<string | null>((resolve) => {
          execFile(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            { cwd: root, timeout: 3000 },
            (err, stdout) => {
              const name = err ? "" : String(stdout).trim();
              resolve(name && name !== "HEAD" ? name : null);
            },
          );
        });
        return { branch };
      }
      case "witness/files/search": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const root = typeof p.cwd === "string" && p.cwd ? p.cwd : cfg.workspaceRoot;
        const query = typeof p.query === "string" ? p.query : "";
        const limit = typeof p.limit === "number" ? p.limit : 20;
        return { files: searchWorkspaceFiles(root, query, limit) };
      }
      case "terminal/create": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        return this.terminals.create({
          cwd: typeof p.cwd === "string" ? p.cwd : cfg.cwd,
          cols: typeof p.cols === "number" ? p.cols : undefined,
          rows: typeof p.rows === "number" ? p.rows : undefined,
          shell: typeof p.shell === "string" ? p.shell : undefined,
        });
      }
      case "terminal/input": {
        this.requireInit();
        const id = String(p.terminalId ?? "");
        if (!id) throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "terminalId required");
        this.terminals.write(id, String(p.data ?? ""));
        return {};
      }
      case "terminal/resize": {
        this.requireInit();
        const id = String(p.terminalId ?? "");
        if (!id) throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "terminalId required");
        this.terminals.resize(id, Number(p.cols ?? 80), Number(p.rows ?? 24));
        return {};
      }
      case "terminal/close": {
        this.requireInit();
        this.terminals.close(String(p.terminalId ?? ""));
        return {};
      }
      case "terminal/replay": {
        this.requireInit();
        return { chunks: this.terminals.replay(String(p.terminalId ?? "")) };
      }
      default:
        throw new RpcError(
          JSONRPC_ERRORS.METHOD_NOT_FOUND,
          `unknown method: ${req.method}`,
        );
    }
  }

  private getSession(p: Record<string, unknown>): LiveSession {
    const id = String(p.sessionId ?? "");
    const session = this.sessions.get(id);
    if (!session) {
      throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, `unknown session: ${id}`);
    }
    return session;
  }

  /** Handle a response arriving from stdin. */
  async handleResponseMessage(msg: RpcMessage): Promise<void> {
    await this.handle(msg);
  }

  /** Release PTY sessions so child shells do not outlive the server. */
  dispose(): void {
    this.terminals.closeAll();
  }
}
