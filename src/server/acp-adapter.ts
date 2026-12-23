import { randomUUID } from "node:crypto";
import { loadConfig } from "../core/config.js";
import type { Config, ContentBlock, PermissionMode } from "../core/types.js";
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
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  searchSessionContents,
  searchWorkspaceFiles,
  writeWorkspaceFile,
} from "./file-search.js";
import { ApprovalPolicy, approvalPolicyFile } from "./approval-policy.js";
import { trustWorkspaceMcp } from "../core/mcp.js";
import {
  addMcpServer,
  listMcpServers,
  listPluginsWithDiscovery,
  listSkills,
  removeMcpServer,
  setPluginEnabled,
} from "./extensions.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { execFile } from "node:child_process";

const PROTOCOL_VERSION = 1;

/** Client permission ids → harness permission modes. */
const PERMISSION_MAP: Record<string, PermissionMode> = {
  chat: "read-only",
  agent: "workspace-write",
  full: "danger-full-access",
};

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};
const MAX_ATTACHMENT_IMAGES = 4;
const MAX_ATTACHMENT_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Turn desktop attachment descriptors into image content blocks.
 * The desktop sends {kind:"image", path} for picked/dropped/pasted
 * images (actual bytes stay on this machine); the server reads them
 * here. Pre-built {type:"image",data,mimeType} blocks pass through.
 * Non-image attachments are referenced by path in the prompt text and
 * read by the model through its file tools, so they are not blocks.
 * Oversized/unsupported files are dropped silently — the path text in
 * the prompt still tells the model where they are.
 */
function resolvePromptAttachments(
  raw: unknown[] | undefined,
  /** Session workspace root: relative attachment paths (`@` mentions,
   *  workspace-relative picks) resolve against it, never the server
   *  process cwd — resolving against cwd silently dropped them. */
  baseDir?: string,
): ContentBlock[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const blocks: ContentBlock[] = [];
  for (const item of raw) {
    if (blocks.length >= MAX_ATTACHMENT_IMAGES) break;
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (
      rec["type"] === "image" &&
      typeof rec["data"] === "string" &&
      typeof rec["mimeType"] === "string"
    ) {
      blocks.push({ type: "image", data: rec["data"], mimeType: rec["mimeType"] });
      continue;
    }
    if (rec["kind"] !== "image" || typeof rec["path"] !== "string") continue;
    const filePath = rec["path"];
    const mimeType = IMAGE_MIME_BY_EXT[extname(filePath).toLowerCase()];
    if (!mimeType) continue;
    const candidates = [
      filePath,
      ...(baseDir && !isAbsolute(filePath) ? [resolve(baseDir, filePath)] : []),
    ];
    for (const candidate of candidates) {
      try {
        const stat = statSync(candidate);
        if (!stat.isFile() || stat.size > MAX_ATTACHMENT_IMAGE_BYTES) continue;
        const data = readFileSync(candidate).toString("base64");
        blocks.push({ type: "image", data, mimeType });
        break;
      } catch {
        /* unreadable path: try the workspace-relative candidate */
      }
    }
  }
  return blocks.length ? blocks : undefined;
}

/** The server side of a small ACP-shaped protocol. */
export class AcpAdapter {
  private sessions = new Map<string, LiveSession>();
  /** One persisted approval store per canonical workspace (audit H1). */
  private approvalPolicies = new Map<string, ApprovalPolicy>();
  private initialized = false;

  /**
   * Extra persisted-session stores merged into list/search/resume beyond the
   * primary cwd-based sessionsDir: the user-level store plus any explicit
   * HARNESS_SESSIONS_DIR_EXTRA (path-delimited; the packaged Electron main
   * passes the user's dev-checkout store there when present). This is what
   * lets a packaged build recognize history created by dev/CLI runs.
   */
  private extraSessionDirs(cfg: Config): string[] {
    const dirs = [join(homedir(), ".witness", "sessions")];
    const extra = process.env.HARNESS_SESSIONS_DIR_EXTRA;
    if (extra) {
      dirs.push(...extra.split(delimiter).map((s) => s.trim()).filter(Boolean));
    }
    return [...new Set(dirs)].filter((d) => d !== cfg.sessionsDir && existsSync(d));
  }

  private allPersistedSummaries(cfg: Config) {
    const byId = new Map<string, ReturnType<typeof Session.listDetailed>[number]>();
    for (const dir of [cfg.sessionsDir, ...this.extraSessionDirs(cfg)]) {
      let summaries: ReturnType<typeof Session.listDetailed> = [];
      try {
        summaries = Session.listDetailed({ ...cfg, sessionsDir: dir });
      } catch {
        summaries = [];
      }
      for (const s of summaries) {
        if (!byId.has(s.id)) byId.set(s.id, s);
      }
    }
    // Never-conversed sessions (handshake session/new that was never
    // prompted) are not history for the desktop list.
    return [...byId.values()].filter((s) => s.turnCount > 0);
  }

  /**
   * Approval rules are scoped per canonical workspace under
   * `~/.witness/approvals/<wsHash>.json` — never in the repo and never shared
   * across unrelated projects (audit H1).
   */
  private policyFor(cfg: Config): ApprovalPolicy {
    const file = approvalPolicyFile(cfg.workspaceRoot);
    let policy = this.approvalPolicies.get(file);
    if (!policy) {
      policy = new ApprovalPolicy(file);
      this.approvalPolicies.set(file, policy);
    }
    return policy;
  }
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

  private handleResponse(msg: { id: RpcId; result?: unknown; error?: { message?: string } }): void {
    const id = String(msg.id);
    if (id.startsWith("browser-")) {
      const result =
        msg.result ?? (msg.error ? { error: msg.error.message ?? "browser control failed" } : {});
      for (const s of this.sessions.values()) {
        if (s.resolveBrowserResult(id, result)) return;
      }
      return;
    }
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
        const requestedCwd = typeof p.cwd === "string" && p.cwd ? p.cwd : undefined;
        const cfg = loadConfig(
          requestedCwd
            ? { ...this.configOverrides, cwd: requestedCwd, workspaceRoot: requestedCwd }
            : this.configOverrides,
        );
        const session = new LiveSession({
          cfg,
          writer: this.writer,
          approvalPolicy: this.policyFor(cfg),
        });
        // Honor a client model/provider selection at creation time too.
        session.applyModelSelection({
          model: typeof p.model === "string" ? p.model : undefined,
          provider: typeof p.provider === "string" ? p.provider : undefined,
          apiKey: typeof p.apiKey === "string" && p.apiKey ? p.apiKey : undefined,
          baseURL: typeof p.baseURL === "string" && p.baseURL ? p.baseURL : undefined,
          reasoningEffort:
            typeof p.reasoningEffort === "string" ? p.reasoningEffort : undefined,
          sandbox: typeof p.sandbox === "string" ? p.sandbox : undefined,
          mode: typeof p.mode === "string" ? p.mode : undefined,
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
        const limitRaw0 = typeof p.limit === "number" ? p.limit : undefined;
        const beforeRaw0 = typeof p.before === "number" ? p.before : undefined;
        // Reuse the live instance when the session already exists in
        // this process: minting a second LiveSession for the same id
        // (history paging does this on every page turn!) leaves two
        // writers appending to one session file, and the orphaned
        // instance's notifications interleave with the current one.
        let session = this.sessions.get(id);
        if (!session) {
          // The session may live in an extra store (dev/CLI history seen from a
          // packaged build): resume from the directory that actually has it.
          const persisted = this.allPersistedSummaries(cfg).find((s) => s.id === id);
          const resumeCfg = persisted
            ? { ...cfg, sessionsDir: dirname(persisted.file) }
            : cfg;
          session = new LiveSession({
            cfg: resumeCfg,
            writer: this.writer,
            sessionId: id,
            approvalPolicy: this.policyFor(resumeCfg),
          });
          this.sessions.set(session.id, session);
        } else if (beforeRaw0 === undefined) {
          // Full re-resume of an already-replayed instance (client
          // switched away and back): allow a fresh tail replay.
          session.resetReplay();
        }
        // Replay derived history so the client can render the resumed
        // conversation without a separate history RPC. Pages are capped
        // server-side (default 300); clients pass `before` (oldest index
        // held) to page backwards through the full history.
        const limitRaw = typeof p.limit === "number" ? p.limit : undefined;
        const beforeRaw = typeof p.before === "number" ? p.before : undefined;
        const page = session.replayHistory(
          limitRaw !== undefined ? Math.min(Math.max(limitRaw, 1), 1000) : undefined,
          beforeRaw,
        );
        return {
          sessionId: session.id,
          replayed: page.shown,
          total: page.total,
          hasMore: page.hasMore,
          oldestIndex: page.oldestIndex,
        };
      }
      case "session/list": {
        this.requireInit();
        const live = [...this.sessions.values()].map((s) => s.summary());
        const liveIds = new Set(live.map((s) => s.id));
        let persisted: Array<Record<string, unknown>> = [];
        try {
          const cfg = loadConfig(this.configOverrides);
          persisted = this.allPersistedSummaries(cfg)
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
              archived: s.archived ?? false,
              tokensIn: s.tokensIn,
              tokensOut: s.tokensOut,
              tokensCached: s.tokensCached,
              file: s.file,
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
        const attachments = resolvePromptAttachments(
          Array.isArray(p.attachments) ? (p.attachments as unknown[]) : undefined,
          session.cwd,
        );
        // Per-prompt model/provider/key/endpoint/reasoning/mode selection.
        session.applyModelSelection({
          model: typeof p.model === "string" ? p.model : undefined,
          provider: typeof p.provider === "string" ? p.provider : undefined,
          apiKey: typeof p.apiKey === "string" && p.apiKey ? p.apiKey : undefined,
          baseURL: typeof p.baseURL === "string" && p.baseURL ? p.baseURL : undefined,
          reasoningEffort:
            typeof p.reasoningEffort === "string" ? p.reasoningEffort : undefined,
          sandbox: typeof p.sandbox === "string" ? p.sandbox : undefined,
          mode: typeof p.mode === "string" ? p.mode : undefined,
        });
        if (typeof p.permission === "string") {
          const perm = PERMISSION_MAP[p.permission];
          if (perm) session.setPermission(perm);
        }
        // Fire-and-forget: prompt acceptance is returned immediately; the
        // actual work streams via session/update notifications, matching ACP v2.
        const skillSelections = Array.isArray(p.skills)
          ? p.skills
              .filter((s): s is string => typeof s === "string")
              .map((s) => s.trim())
              .filter((s) => /^[\w-]+$/.test(s))
              .slice(0, 4)
          : [];
        void session.prompt(text, attachments, { skills: skillSelections }).catch((e) => {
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
        const root = typeof p.cwd === "string" && p.cwd ? p.cwd : cfg.workspaceRoot;
        return {
          files: workspaceDiff({ ...cfg, cwd: root, workspaceRoot: root }),
        };
      }
      case "witness/approvals/list": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        return { rules: this.policyFor(cfg).list() };
      }
      case "witness/approvals/revoke": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const key = typeof p.key === "string" ? p.key : "";
        return { ok: this.policyFor(cfg).revoke(key) };
      }
      case "witness/sessions/search": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const query = typeof p.query === "string" ? p.query : "";
        let hits: ReturnType<typeof searchSessionContents> = [];
        try {
          hits = searchSessionContents(this.allPersistedSummaries(cfg), query, cfg.cwd);
        } catch {
          hits = [];
        }
        return { sessions: hits };
      }
      case "witness/skills/list": {
        this.requireInit();
        return { skills: listSkills() };
      }
      case "witness/mcp/list": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        return await listMcpServers(
          cfg,
          p.probe === true,
          typeof p.onlyName === "string" && p.onlyName ? p.onlyName : undefined,
        );
      }
      case "witness/mcp/add": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const s = (p.server ?? {}) as Record<string, unknown>;
        const envRaw = s.env && typeof s.env === "object" ? (s.env as Record<string, unknown>) : {};
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(envRaw)) {
          if (typeof v === "string") env[k] = v;
        }
        return {
          ok: addMcpServer(cfg, {
            name: String(s.name ?? ""),
            command: String(s.command ?? ""),
            args: Array.isArray(s.args)
              ? s.args.filter((a): a is string => typeof a === "string")
              : undefined,
            env,
          }),
        };
      }
      case "witness/mcp/remove": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        return { ok: removeMcpServer(cfg, String(p.name ?? "")) };
      }
      case "witness/mcp/trust-workspace": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const root = typeof p.cwd === "string" && p.cwd ? p.cwd : cfg.workspaceRoot;
        return { ok: trustWorkspaceMcp(root) };
      }
      case "witness/plugins/list": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        return { plugins: await listPluginsWithDiscovery(cfg) };
      }
      case "witness/plugins/set-enabled": {
        this.requireInit();
        const name = String(p.name ?? "");
        if (!name) throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "name required");
        const disabled = setPluginEnabled(name, p.enabled !== false);
        return { ok: true, disabled };
      }
      case "witness/sessions/archive": {
        this.requireInit();
        const id = String(p.sessionId ?? p.id ?? "");
        if (!id) throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId required");
        const archived = p.archived !== false;
        const live = this.sessions.get(id);
        if (live) {
          live.archive(archived);
          return { ok: true };
        }
        const cfg = loadConfig(this.configOverrides);
        const persisted = this.allPersistedSummaries(cfg).find((s) => s.id === id);
        if (!persisted) return { ok: false };
        const session = Session.resume(
          { ...cfg, sessionsDir: dirname(persisted.file) },
          persisted.file,
        );
        session.append({
          type: "thread/archive",
          archived,
        } as never);
        return { ok: true };
      }
      case "witness/sessions/rename": {
        this.requireInit();
        const id = String(p.sessionId ?? p.id ?? "");
        const title = String(p.title ?? "").trim();
        if (!id || !title) {
          throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId and title required");
        }
        const live = this.sessions.get(id);
        if (live) {
          live.rename(title);
          return { ok: true };
        }
        const cfg = loadConfig(this.configOverrides);
        const persisted = this.allPersistedSummaries(cfg).find((s) => s.id === id);
        if (!persisted) return { ok: false };
        const session = Session.resume(
          { ...cfg, sessionsDir: dirname(persisted.file) },
          persisted.file,
        );
        session.append({
          type: "thread/title",
          title,
        } as never);
        return { ok: true };
      }
      case "witness/sessions/fork": {
        this.requireInit();
        const id = String(p.sessionId ?? p.id ?? "");
        if (!id) throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId required");
        const cfg = loadConfig(this.configOverrides);
        const persisted = this.allPersistedSummaries(cfg).find((s) => s.id === id);
        if (!persisted) return { ok: false };
        const sessionsDir = dirname(persisted.file);
        const source = Session.resume({ ...cfg, sessionsDir }, persisted.file);
        const meta = source.all.find((e) => e.type === "thread/meta") as
          | { cwd?: string; provider?: Config["provider"]; model?: string; contextWindow?: number }
          | undefined;
        const forked = Session.create({
          ...cfg,
          sessionsDir,
          cwd: meta?.cwd ?? cfg.cwd,
          provider: meta?.provider ?? cfg.provider,
          model: meta?.model ?? cfg.model,
          contextWindow: meta?.contextWindow ?? cfg.contextWindow,
        });
        for (const ev of source.all) {
          if (ev.type === "thread/meta") continue;
          const { seq: _seq, ...rest } = ev as unknown as Record<string, unknown>;
          forked.append(rest as never);
        }
        const base =
          persisted.title?.trim() ||
          persisted.firstPrompt?.trim().slice(0, 60) ||
          "未命名会话";
        const title = `${base}（分叉）`;
        forked.append({ type: "thread/title", title } as never);
        // A fork starts unarchived even when the source was archived.
        forked.append({ type: "thread/archive", archived: false } as never);
        return { ok: true, sessionId: forked.id, title };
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
      case "witness/files/read": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const root = typeof p.cwd === "string" && p.cwd ? p.cwd : cfg.workspaceRoot;
        const rel = typeof p.path === "string" ? p.path : "";
        const file = rel ? readWorkspaceFile(root, rel) : undefined;
        if (!file) {
          throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "file not found in workspace");
        }
        return { file };
      }
      case "witness/files/write": {
        this.requireInit();
        const cfg = loadConfig(this.configOverrides);
        const root = typeof p.cwd === "string" && p.cwd ? p.cwd : cfg.workspaceRoot;
        const rel = typeof p.path === "string" ? p.path : "";
        const content = typeof p.content === "string" ? p.content : undefined;
        if (!rel || content === undefined) {
          throw new RpcError(JSONRPC_ERRORS.INVALID_PARAMS, "path and content required");
        }
        return { ok: writeWorkspaceFile(root, rel, content) };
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
