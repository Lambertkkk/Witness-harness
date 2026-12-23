import { randomUUID } from "node:crypto";
import type {
  ApprovalAnswer,
  CallId,
  Config,
  ContentBlock,
  Event,
  Message,
  PermissionMode,
  StreamEvent,
} from "../core/types.js";
import { asSessionId } from "../core/types.js";
import { Session } from "../core/session.js";
import { AgentLoop } from "../core/loop.js";
import {
  SubagentRegistry,
  formatSettlementNotice,
  type SubagentEntry,
  type SubagentHost,
} from "../core/subagent.js";
import { applyProfile, PROVIDERS, switchProvider } from "../core/config.js";
import type { Provider } from "../core/types.js";
import { DeepSeekAdapter } from "../llm/deepseek.js";
import { TraeAdapter } from "../llm/trae.js";
import { WorkbuddyAdapter } from "../llm/workbuddy.js";
import { buildSymbolMap } from "../core/symbols.js";
import { modelCaps, normalizeModelId, supportsComputerUse } from "../core/models.js";
import { lineDiffStats } from "../tools/filesystem.js";
import { approvalScope } from "../tools/bash.js";
import type { ApprovalPolicy } from "./approval-policy.js";
import {
  listPlugins,
  pluginModelSupportsImages,
  readPluginCredential,
  skillCatalogSections,
  skillSectionsFor,
  trustedReadRoots,
  type PluginCredential,
} from "./extensions.js";
import type { JsonLineWriter } from "./protocol.js";

/** First line of model output, unquoted and length-capped, as a title. */
function sanitizeTitle(raw: string): string | undefined {
  const first =
    raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) ?? "";
  const cleaned = first
    .replace(/^["'“”‘’「『《]+/, "")
    .replace(/["'”」』》。.!！?？:：]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > 24 ? cleaned.slice(0, 24) : cleaned;
}

/** Deterministic fallback title from the user's own first words. */
function extractiveTitle(text: string): string | undefined {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > 24 ? t.slice(0, 24) : t;
}

/** Max derived messages replayed on resume; older history stays on disk. */
export const HISTORY_REPLAY_LIMIT = 300;

export type LiveSessionOptions = {
  cfg: Config;
  writer: JsonLineWriter;
  /** Session id to resume; otherwise a new session is created. */
  sessionId?: string;
  /** MCP tools and skill prompt sections supplied by the host. */
  extraTools?: ConstructorParameters<typeof AgentLoop>[2];
  promptSections?: string[];
  /** Shared persisted "always allow" rules; absent = ask every time. */
  approvalPolicy?: ApprovalPolicy;
};

type PendingApproval = {
  resolve: (answer: ApprovalAnswer) => void;
  timer?: NodeJS.Timeout;
  name: string;
  reason: string;
  turnId?: string;
  /** Tool-declared approval scope (bash subcommand, script hash, …). */
  scope?: string;
};

/**
 * One live witness session: owns a Session + AgentLoop, maps RunInput hooks to
 * protocol notifications/requests, and serializes concurrent prompts.
 */
/**
 * Which file a replayed tool call created, parsed from its result
 * text (write_file: 「已写入 <rel>（N 字符）」; computer_screenshot:
 * 「截图已保存到 <abs>…」). Mirrors the live onFileCreated sources;
 * bash-created files were never tracked live either.
 */
function replayCreatedPath(
  name: string,
  argsJson: string,
  summary: string,
  ok: boolean,
): string | undefined {
  if (!ok) return undefined;
  if (name === "write_file") {
    const fromSummary = /^已写入\s+(.+?)（/m.exec(summary)?.[1]?.trim();
    if (fromSummary) return fromSummary;
    try {
      const a = JSON.parse(argsJson || "{}") as { path?: unknown };
      return typeof a.path === "string" && a.path ? a.path : undefined;
    } catch {
      return undefined;
    }
  }
  if (name === "computer_screenshot") {
    return /保存到\s+([^\s（]+)/.exec(summary)?.[1];
  }
  return undefined;
}

export class LiveSession {
  readonly id: string;
  private session: Session;
  private cfg: Config;
  private writer: JsonLineWriter;
  private extraTools: NonNullable<LiveSessionOptions["extraTools"]>;
  private promptSections: string[];
  private adapter?: DeepSeekAdapter;
  private running = false;
  private controller?: AbortController;
  private pendingApprovals = new Map<string, PendingApproval>();
  private pendingBrowser = new Map<
    string,
    { resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private approvalPolicy?: ApprovalPolicy;
  /** Continuable sub-agents owned by this session (ADR 0050). */
  private subagentRegistry?: SubagentRegistry;
  private steerQueue: string[] = [];
  private followQueue: Array<{ text: string; attachments?: ContentBlock[] }> = [];
  private seq = 0;
  private replayed = false;

  constructor(opts: LiveSessionOptions) {
    this.cfg = opts.cfg;
    this.writer = opts.writer;
    this.extraTools = opts.extraTools ?? [];
    this.promptSections = opts.promptSections ?? [];
    this.approvalPolicy = opts.approvalPolicy;
    this.session = opts.sessionId
      ? Session.resume(this.cfg, opts.sessionId)
      : Session.create(this.cfg);
    this.id = this.session.id as string;
    if (opts.sessionId) {
      // Seed cumulative totals + archive state from the already-loaded
      // log events — no directory scan (listDetailed over every stored
      // session made each cold resume pay seconds of IO).
      try {
        const totals = this.session.usageTotals();
        this.usageBaseIn = totals.tokensIn;
        this.usageBaseOut = totals.tokensOut;
        this.usageBaseCached = totals.tokensCached;
        this.archivedFlag = totals.archived;
      } catch {
        /* totals fall back to this-process accumulation */
      }
    }
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Workspace root attachment paths resolve against (`@` mentions
   *  arrive workspace-relative; the server process cwd is unrelated). */
  get cwd(): string {
    return this.cfg.workspaceRoot || this.cfg.cwd;
  }

  /** Emit a protocol notification with a monotonic per-session seq. */
  private notify(method: string, params: Record<string, unknown> = {}): void {
    this.writer.notify(method, { sessionId: this.id, seq: ++this.seq, ...params });
  }

  private currentTurnId = "";

  private handleStreamEvent = (e: StreamEvent): void => {
    if (e.type === "turn_start") this.currentTurnId = String(e.turnId ?? "");
    if (e.type === "usage") {
      this.usageIn += e.inputTokens;
      this.usageOut += e.outputTokens;
      this.usageCached += e.cachedTokens;
    }
    this.notify("session/update", { update: e });
  };

  /** Run one prompt. Only one run may be active per session.
   *  `opts.skills` are user-explicit composer selections (`$name`):
   *  they get strong must-execute sections for this turn only. */
  async prompt(
    text: string,
    attachments?: ContentBlock[],
    opts?: { skills?: string[] },
  ): Promise<void> {
    if (this.running) {
      // A prompt sent while running waits as a follow-up turn — WITH
      // its attachments (queued sends previously dropped image blocks
      // on the floor). Skills are run-scoped and don't survive the
      // queue; the prompt text still carries any $mentions.
      this.followQueue.push({ text, attachments });
      this.notify("session/update", {
        update: { type: "notice", level: "info", message: "已排队到下一轮" },
      });
      return;
    }
    this.running = true;
    const controller = new AbortController();
    this.controller = controller;

    // Symbol map is a startup scan in the CLI; do it lazily per session here.
    // Bounded by a timeout: a pathological workspace (home dir, huge tree)
    // must never make the first prompt sit silent — degrade to no map.
    if (this.cfg.symbolMap === undefined) {
      const scanned = await Promise.race([
        buildSymbolMap(this.cfg.workspaceRoot).catch(() => ""),
        new Promise<string>((resolve) => setTimeout(() => resolve(""), 3000)),
      ]);
      this.cfg = { ...this.cfg, symbolMap: scanned };
    }
    // Wire-protocol adapters by endpoint host: Trae's llm_utils_chat and
    // WorkBuddy's chat contract both need their own translation; matching
    // is by hostname (trae-api-cn.mchost.guru does NOT contain "trae.cn",
    // which is why Trae chat never reached TraeAdapter before).
    let hostname = "";
    try {
      hostname = new URL(this.cfg.baseURL).hostname.toLowerCase();
    } catch {
      hostname = "";
    }
    const wantTrae = hostname.includes("trae");
    const wantWorkbuddy =
      !wantTrae &&
      (!!this.pluginCredential ||
        hostname.includes("copilot.tencent.com") ||
        hostname.includes("tencentbuddy") ||
        hostname.includes("workbuddy"));
    // Image capability for this model: catalog-declared when known,
    // Trae models are multimodal by roster, DeepSeek/LongCat chat
    // models are text-only, OpenAI by family; otherwise undefined
    // (pass images through and let the gateway decide).
    const supportsImages = ((): boolean | undefined => {
      if (wantTrae) return pluginModelSupportsImages("trae", this.cfg.model) ?? true;
      if (this.pluginCredential) {
        return (
          pluginModelSupportsImages(this.pluginProviderId ?? "", this.cfg.model) ??
          this.pluginSupportsImages
        );
      }
      if (wantWorkbuddy) return pluginModelSupportsImages("workbuddy", this.cfg.model);
      // Direct DeepSeek: the deepseek-flash backend is 1214, which
      // officially supports vision; V4-Pro/legacy ids are text-only.
      // Unknown ids stay undefined (pass through, gateway decides).
      if (this.cfg.provider === "deepseek") {
        return modelCaps(this.cfg.provider, this.cfg.model).vision;
      }
      if (this.cfg.provider === "opencode-go") {
        return modelCaps(this.cfg.provider, this.cfg.model).vision;
      }
      if (this.cfg.provider === "longcat") return false;
      if (this.cfg.provider === "openai") {
        return /^gpt-(4o|4\.1|5|chatgpt)/i.test(this.cfg.model) || undefined;
      }
      return undefined;
    })();
    if (this.cfg.supportsImages !== supportsImages) {
      this.cfg = { ...this.cfg, supportsImages };
    }
    const wantKind = wantTrae ? "trae" : wantWorkbuddy ? "workbuddy" : "standard";
    const haveKind =
      this.adapter instanceof TraeAdapter
        ? "trae"
        : this.adapter instanceof WorkbuddyAdapter
          ? "workbuddy"
          : "standard";
    if (
      !this.adapter ||
      this.adapter.cfg.provider !== this.cfg.provider ||
      this.adapter.cfg.apiKey !== this.cfg.apiKey ||
      this.adapter.cfg.baseURL !== this.cfg.baseURL ||
      this.adapter.cfg.model !== this.cfg.model ||
      this.adapter.cfg.supportsImages !== this.cfg.supportsImages ||
      haveKind !== wantKind
    ) {
      this.adapter = wantTrae
        ? new TraeAdapter(this.cfg, {
            refreshToken: this.pluginCredential?.refreshToken,
            authFile: this.pluginCredential?.filePath,
            credentialIndex: this.pluginCredential?.credentialIndex,
            host: this.pluginCredential?.host,
            edition: this.pluginCredential?.edition,
            userId: this.pluginCredential?.userId,
          })
        : wantWorkbuddy
          ? new WorkbuddyAdapter(this.cfg, {
              refreshToken: this.pluginCredential?.refreshToken,
              authFile: this.pluginCredential?.filePath,
              accessField: this.pluginCredential?.auth?.field,
              refreshField: this.pluginCredential?.auth?.refreshField,
            })
          : new DeepSeekAdapter(this.cfg, { sessionId: this.id });
    }

    const subagentHost: SubagentHost = {
      registry: this.subagentRegistryForHost(),
      adapter: this.adapter,
      browserControl: (op, args) => this.controlBrowser(op, args),
      computer: supportsComputerUse(this.cfg.provider, this.cfg.model),
      extraTools: this.extraTools,
      rootSessionId: this.id,
      askApproval: (child, callId, name, reason, o) =>
        this.askApproval(callId, name, `[子Agent「${child.description}」] ${reason}`, {
          ...o,
          turnId: this.currentTurnId || o?.turnId,
        }),
    };

    const loop = new AgentLoop(
      this.cfg,
      this.session,
      this.extraTools,
      [
        ...this.promptSections,
        // Standing rule: inspecting renders/screenshots must never pop
        // OS windows onto the user's desktop. Models kept launching
        // Edge via `start msedge ...file.png` to eyeball PPT renders,
        // stealing focus mid-task; the embedded browser (background
        // by default) and image-capable read_file cover the need.
        "## 后台查看规则\n查看本地图片、PDF 或渲染结果时，默认使用内置浏览器工具：browser_navigate 打开 file:// 地址后用 browser_screenshot/snapshot 查看，或直接用 read_file 读取图片。不要使用 start、msedge、xdg-open 或任何系统打开器把窗口弹到桌面抢占焦点；技能工作流要求打开渲染图检查时同样适用（改用内置浏览器后台查看）。例外：仅当用户明确要求在外部程序中打开，或内置浏览器已尝试且失败/空白时，才可回退到系统打开器。",
        ...skillCatalogSections(),
        ...skillSectionsFor(opts?.skills ?? []),
      ],
      {
        adapter: this.adapter,
        browserControl: (op, args) => this.controlBrowser(op, args),
        // Computer-use tools only for models trained for it (1214+);
        // known pre-1214 builds (V4-Pro/legacy) don't get the surface.
        computer: supportsComputerUse(this.cfg.provider, this.cfg.model),
        expert: this.expertMode,
        subagentHost,
      },
    );

    // First-ever user turn in this session → title it afterwards (below).
    const isFirstTurn =
      this.session.deriveMessages().filter((m) => m.role === "user").length === 0;

    try {
      await loop.run({
        prompt: text,
        ...(attachments?.length ? { attachments } : {}),
        signal: controller.signal,
        requestAbort: () => controller.abort(),
        askApproval: (callId, name, reason, opts) =>
          this.askApproval(callId, name, reason, opts),
        steering: () => this.steerQueue.shift(),
        followUp: () => {
          const q = this.followQueue.shift();
          return q ? { prompt: q.text, attachments: q.attachments } : undefined;
        },
        onTodos: (todos) => {
          this.notify("session/update", { update: { type: "todos", todos } });
        },
        onEvent: this.handleStreamEvent,
      });
      if (isFirstTurn) {
        // Fire-and-forget: naming must never delay or break the turn.
        void this.ensureTitle(text).catch(() => {});
      }
    } finally {
      this.running = false;
      this.controller = undefined;
      this.rejectAllApprovals("run ended before approval");
      this.rejectAllBrowser("run ended before browser control completed");
    }
  }

  /**
   * Name a brand-new session from its first exchange. Prefers a title the
   * loop already persisted (DeepSeek server-side title, ADR 0016); otherwise
   * asks the current model for a one-line summary (bounded, 8s), falling
   * back to the user's own first words. Persists thread/title and notifies
   * the client so the sidebar renames live. Never throws.
   */
  private async ensureTitle(firstUserText: string): Promise<void> {
    let existing: string | undefined;
    try {
      existing =
        Session.listDetailed(this.cfg)
          .find((s) => s.id === this.id)
          ?.title?.trim() || undefined;
    } catch {
      existing = undefined;
    }
    const title =
      existing ?? (await this.summarizeTitle(firstUserText)) ?? extractiveTitle(firstUserText);
    if (!title) return;
    if (!existing) {
      this.session.append({
        type: "thread/title",
        title,
      } as Omit<Event, "seq"> as Event);
    }
    this.notify("session/update", { update: { type: "session_title", title } });
  }

  private async summarizeTitle(firstUserText: string): Promise<string | undefined> {
    const adapter = this.adapter;
    if (!adapter) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const messages: Message[] = [
        {
          role: "system",
          content:
            "你是会话标题生成器。只输出标题本身：不超过12个字，不加引号、标点或解释。",
        },
        {
          role: "user",
          content: `概括下面这段请求的主要意图，只输出标题：\n${firstUserText.slice(0, 500)}`,
        },
      ];
      let out = "";
      for await (const chunk of adapter.stream(messages, [], controller.signal, {
        thinking: false,
      })) {
        if (chunk.type === "text") {
          out += chunk.delta;
          if (out.length > 200) break;
        }
      }
      return sanitizeTitle(out);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Queue a mid-run steering message (next-step). */
  steer(text: string): void {
    this.steerQueue.push(text);
    this.notify("session/update", {
      update: { type: "notice", level: "info", message: "已插话到下一步" },
    });
  }

  /** Persistent continuable-subagent registry for this session. */
  private subagentRegistryForHost(): SubagentRegistry {
    return (this.subagentRegistry ??= new SubagentRegistry({
      onSettled: (entry) =>
        this.deliverSubagentNotice(formatSettlementNotice(entry), entry.description),
      onChildMessage: (entry, message) =>
        this.deliverSubagentNotice(`[子Agent ${entry.id} 发来消息]\n${message}`, entry.description),
      askApproval: (child, callId, name, reason, o) =>
        this.askApproval(callId, name, `[子Agent「${child.description}」] ${reason}`, {
          ...o,
          turnId: this.currentTurnId || o?.turnId,
        }),
    }));
  }

  /**
   * Wake this session with a background-child notice: steer at the
   * next step boundary while running, otherwise start a turn so
   * the model sees the settlement (DSH continuable semantics).
   * Aborts from cancel() suppress the wake (abortRoot marks them).
   */
  private deliverSubagentNotice(text: string, description: string): void {
    this.notify("session/update", {
      update: { type: "notice", level: "info", message: `子Agent「${description}」有新进展` },
    });
    if (this.running) {
      this.steerQueue.push(text);
    } else {
      void this.prompt(text).catch(() => {});
    }
  }

  cancel(): void {
    this.subagentRegistry?.abortRoot(this.id);
    this.controller?.abort();
    this.rejectAllApprovals("cancelled");
    this.rejectAllBrowser("cancelled");
    this.notify("session/update", {
      update: { type: "turn_end", turnId: "", reason: "aborted" },
    });
  }

  /** Ask the client to approve a tool call; resolves when JSON-RPC reply arrives. */
  private askApproval(
    callId: CallId,
    name: string,
    reason: string,
    opts?: { turnId?: string; scope?: string },
  ): Promise<ApprovalAnswer> {
    const turnId = opts?.turnId;
    const scope = opts?.scope;
    // Audit H1 defense in depth: a bash request may only take the persisted
    // shortcut when the supplied scope equals the scope freshly derived from
    // the exact command in the prompt. A missing/mismatched/stale scope (e.g.
    // a compound line that inherited a family key) always prompts.
    let policyScope = scope;
    if (name === "bash") {
      const prefix = "执行命令：";
      const cmd = reason.startsWith(prefix) ? reason.slice(prefix.length) : "";
      if (!cmd || !scope || scope !== approvalScope(cmd)) policyScope = undefined;
    }
    if (this.approvalPolicy?.allows(name, reason, policyScope)) {
      this.notify("session/update", {
        update: { type: "notice", level: "info", message: `已按记忆规则自动允许：${name}` },
      });
      return Promise.resolve({ decision: "accept_session" });
    }
    const id = `approval-${callId}-${randomUUID()}`;
    return new Promise<ApprovalAnswer>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(id);
        // Tell the client the card expired: without this its buttons
        // stay live and a late click silently answers a dead request.
        this.notify("session/update", {
          update: { type: "approval_timeout", approvalId: id, callId },
        });
        resolve({ decision: "decline" });
      }, 5 * 60 * 1000);
      this.pendingApprovals.set(id, { resolve, timer, name, reason, turnId, scope });
      this.writer.send({
        id,
        method: "session/request_permission",
        params: { sessionId: this.id, callId, name, reason, ...(turnId ? { turnId } : {}) },
      });
    });
  }

  /** True when this session is waiting on the given approval id. */
  ownsApproval(id: string): boolean {
    return this.pendingApprovals.has(id);
  }

  resolveApproval(id: string, answer: ApprovalAnswer): boolean {
    const p = this.pendingApprovals.get(id);
    if (!p) return false;
    // Stale decision: the turn that asked has already moved on.
    if (p.turnId && this.currentTurnId && p.turnId !== this.currentTurnId) return false;
    if (p.timer) clearTimeout(p.timer);
    this.pendingApprovals.delete(id);
    if (answer.decision === "accept_session") {
      this.approvalPolicy?.remember(p.name, p.reason, p.scope);
    }
    p.resolve(answer);
    return true;
  }

  private rejectAllApprovals(reason: string): void {
    for (const [id, p] of this.pendingApprovals) {
      if (p.timer) clearTimeout(p.timer);
      this.notify("session/update", {
        update: { type: "approval_timeout", approvalId: id },
      });
      p.resolve({ decision: "decline", feedback: reason });
    }
    this.pendingApprovals.clear();
  }

  /**
   * Drive the desktop's embedded browser: send a witness/browser/control
   * request to the client (renderer forwards it to the Electron main
   * process view) and resolve with its result. 30s timeout so a missing
   * bridge degrades to an error result instead of hanging the turn.
   */
  private controlBrowser(op: string, args?: Record<string, unknown>): Promise<unknown> {
    const id = `browser-${randomUUID()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingBrowser.delete(id);
        resolve({ error: "browser control timed out (桌面端未响应)" });
      }, 30_000);
      this.pendingBrowser.set(id, { resolve, timer });
      this.writer.send({
        id,
        method: "witness/browser/control",
        params: { sessionId: this.id, op, args: args ?? {} },
      });
    });
  }

  /** Route a browser-control response from AcpAdapter; true when claimed. */
  resolveBrowserResult(id: string, result: unknown): boolean {
    const p = this.pendingBrowser.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pendingBrowser.delete(id);
    p.resolve(result);
    return true;
  }

  private rejectAllBrowser(reason: string): void {
    for (const [id, p] of this.pendingBrowser) {
      clearTimeout(p.timer);
      p.resolve({ error: reason });
    }
    this.pendingBrowser.clear();
  }

  /** Allow a fresh tail replay after this instance already replayed
   *  once (client switched away and back). Paging (before=…) bypasses
   *  the guard on its own and does not need this. */
  resetReplay(): void {
    this.replayed = false;
  }

  /**
   * Replay the derived history as session/update notifications so a
   * resumed client can render the conversation. deriveMessages() already
   * applies compaction masks and rollbacks; tool results are re-paired
   * with their calls by id. Idempotent per LiveSession instance.
   */
  replayHistory(
    limit = HISTORY_REPLAY_LIMIT,
    before?: number,
  ): { shown: number; total: number; hasMore: boolean; oldestIndex: number } {
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : HISTORY_REPLAY_LIMIT;
    // Paging: `before` is the exclusive end index into deriveMessages()
    // (the oldest index the client already has). Omit it for the most
    // recent page. Older pages may replay any number of times.
    const pagingBack = typeof before === "number" && Number.isFinite(before);
    if (this.replayed && !pagingBack) {
      const total0 = this.session.deriveMessages().length;
      return { shown: 0, total: total0, hasMore: total0 > 0, oldestIndex: total0 };
    }
    if (!pagingBack) this.replayed = true;

    const textOf = (content: string | ContentBlock[] | null): string => {
      if (!content) return "";
      if (typeof content === "string") return content;
      return content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("");
    };

    const all = this.session.deriveMessages();
    const toolResults = new Map<string, string>();
    for (const m of all) {
      if (m.role === "tool") {
        toolResults.set(
          String(m.tool_call_id),
          typeof m.content === "string" ? m.content : JSON.stringify(m.content),
        );
      }
    }

    // Page slice: the most recent `cap` messages ending at `end`.
    // The client records oldestIndex/hasMore from the result and
    // pages backwards by passing before=oldestIndex.
    const end = pagingBack
      ? Math.min(Math.max(Math.floor(before), 0), all.length)
      : all.length;
    const start = Math.max(0, end - cap);
    const messages = all.slice(start, end);

    // Line-diff stats per tool call for history replay (live runs carry
    // them on tool_end; the log doesn't persist details). Rebuilt by
    // walking the log from the top so overwrites diff against the
    // content held at that point, even when this page starts mid-file.
    const replayStats = new Map<string, { linesAdded: number; linesRemoved: number }>();
    {
      const contents = new Map<string, string>();
      for (const pm of all.slice(0, end)) {
        if (pm.role !== "assistant") continue;
        for (const tc of pm.tool_calls ?? []) {
          // Name first: parsing every tool call's arguments (bash
          // commands etc.) just to find write/edit calls made resume
          // measurably slower on long sessions.
          if (tc.name !== "write_file" && tc.name !== "edit_file") continue;
          let a: Record<string, unknown>;
          try {
            a = JSON.parse(tc.arguments || "{}") as Record<string, unknown>;
          } catch {
            continue;
          }
          const path = typeof a.path === "string" ? a.path : "";
          if (!path) continue;
          if (tc.name === "write_file" && typeof a.content === "string") {
            const stats = lineDiffStats(contents.get(path) ?? "", a.content);
            if (stats) replayStats.set(String(tc.id), stats);
            contents.set(path, a.content);
          } else if (
            tc.name === "edit_file" &&
            typeof a.old_string === "string" &&
            typeof a.new_string === "string"
          ) {
            const stats = lineDiffStats(a.old_string, a.new_string);
            if (stats) replayStats.set(String(tc.id), stats);
            const prev = contents.get(path);
            if (prev) contents.set(path, prev.replace(a.old_string, a.new_string));
          }
        }
      }
    }

    for (const m of messages) {
      if (m.role === "user") {
        const text = textOf(m.content).trim();
        // Sent images survive in history: replay the image blocks too
        // (the session log stores them; the client renders thumbs).
        const images = Array.isArray(m.content)
          ? m.content
              .filter((b): b is Extract<ContentBlock, { type: "image" }> => b.type === "image")
              .map((b) => ({ data: b.data, mimeType: b.mimeType }))
          : [];
        if (text || images.length) {
          this.notify("session/update", {
            update: {
              type: "user_message",
              text,
              ...(images.length ? { images } : {}),
            },
          });
        }
      } else if (m.role === "assistant") {
        if (m.reasoning_content) {
          this.notify("session/update", {
            update: { type: "reasoning_delta", delta: m.reasoning_content },
          });
        }
        const text = textOf(m.content ?? "");
        if (text) this.notify("session/update", { update: { type: "text_delta", delta: text } });
        for (const tc of m.tool_calls ?? []) {
          this.notify("session/update", {
            update: { type: "tool_start", callId: tc.id, name: tc.name, args: tc.arguments },
          });
          const summary = toolResults.get(String(tc.id)) ?? "";
          const ok = !/(^|\n)\s*(Error|error)[:\s]/.test(summary);
          const stats = ok ? replayStats.get(String(tc.id)) : undefined;
          this.notify("session/update", {
            update: {
              type: "tool_end",
              callId: tc.id,
              ok,
              summary: summary.slice(0, 2000),
              durationMs: 0,
              ...(stats ? { linesAdded: stats.linesAdded, linesRemoved: stats.linesRemoved } : {}),
            },
          });
          // Rebuild the end-of-turn deliverable card the live run
          // emitted from onFileCreated (per-run, never persisted):
          // write_file reports its relative path in the result text,
          // computer_screenshot reports the saved absolute path.
          const createdPath = replayCreatedPath(tc.name, tc.arguments, summary, ok);
          if (createdPath) {
            this.notify("session/update", {
              update: { type: "files_created", paths: [createdPath] },
            });
          }
        }
      }
    }
    return {
      shown: messages.length,
      total: all.length,
      hasMore: start > 0,
      oldestIndex: start,
    };
  }

  /** Switch the model for subsequent prompts (adapter rebuilt lazily). */
  setModel(model: string): void {
    const canonical =
      model && this.cfg.provider === "deepseek" ? normalizeModelId(model) : model;
    if (canonical && canonical !== this.cfg.model) {
      this.cfg = { ...this.cfg, model: canonical };
      this.adapter = undefined;
    }
  }

  /** Switch the permission mode for subsequent prompts. */
  setPermission(mode: PermissionMode): void {
    if (mode !== this.cfg.permissionMode) {
      this.cfg = { ...this.cfg, permissionMode: mode };
    }
  }

  /**
   * Apply a client model selection: provider switch (re-deriving endpoint
   * and key per-provider), optional endpoint/key overrides, and reasoning
   * effort. A custom provider uses applyProfile with the client endpoint.
   * All fields are optional and validated; unknown providers are ignored.
   */
  applyModelSelection(sel: {
    model?: string;
    provider?: string;
    apiKey?: string;
    baseURL?: string;
    reasoningEffort?: string;
    /** File sandbox tier: "workspace" | "trusted" | "off". */
    sandbox?: string;
    /** Prompt mode: "minimal" (default, unchanged) or "expert"
     *  (adds the expert prompt section; nothing else changes). */
    mode?: string;
  }): void {
    if (sel.mode === "expert") this.expertMode = true;
    else if (sel.mode === "minimal") this.expertMode = false;
    let cfg = this.cfg;
    const prov = sel.provider;
    // Plugin-registered providers (and the generic "custom" endpoint) are
    // applied as custom profiles: endpoint + model + key come from the
    // client selection, provider type stays the current one.
    const isCustomLike =
      prov === "custom" || (!!prov && !(prov in PROVIDERS));
    if (isCustomLike && sel.baseURL && sel.model) {
      // Plugin providers may reuse a local desktop login (Trae JWT file,
      // WorkBuddy vault) instead of a pasted API key. The token is read
      // server-side at apply time and never leaves this process.
      let pluginKey = sel.apiKey;
      this.pluginCredential = undefined;
      this.pluginProviderId = undefined;
      this.pluginSupportsImages = undefined;
      if (prov && prov !== "custom") {
        const plugin = listPlugins(this.cfg).find((p) => p.provider?.id === prov);
        if (plugin?.provider?.auth) {
          const credential = readPluginCredential(plugin.provider.auth);
          if (credential) {
            this.pluginCredential = credential;
            this.pluginProviderId = prov;
            this.pluginSupportsImages = plugin.provider.models.find(
              (m) => m.id === sel.model,
            )?.supportsImages;
            pluginKey = pluginKey || credential.accessToken;
          }
        }
      }
      cfg = applyProfile(cfg, {
        name: "desktop-custom",
        provider: cfg.provider,
        baseURL: sel.baseURL,
        model: sel.model,
        apiKey: pluginKey,
      });
      this.endpointCustom = true;
    } else if (
      prov &&
      prov in PROVIDERS &&
      (prov !== cfg.provider || this.endpointCustom)
    ) {
      this.pluginCredential = undefined;
      this.pluginProviderId = undefined;
      this.pluginSupportsImages = undefined;
      // switchProvider short-circuits same-provider switches (keeps the
      // current endpoint/key by design); force a full preset reset by
      // switching away from a placeholder provider first.
      const placeholder: Provider = prov === "deepseek" ? "longcat" : "deepseek";
      cfg = switchProvider(
        { ...cfg, provider: placeholder },
        prov as Provider,
        sel.model,
      );
      this.endpointCustom = false;
      if (sel.apiKey) cfg = { ...cfg, apiKey: sel.apiKey };
      if (sel.baseURL) {
        cfg = applyProfile(cfg, {
          name: "desktop-custom",
          provider: cfg.provider,
          baseURL: sel.baseURL,
          model: cfg.model,
          apiKey: cfg.apiKey,
        });
        this.endpointCustom = true;
      }
    } else {
      if (prov) {
        this.pluginCredential = undefined;
        this.pluginProviderId = undefined;
        this.pluginSupportsImages = undefined;
      }
      // Same-provider model pick: canonicalize friendly/display DeepSeek ids
      // (deepseek-v4.1-flash → deepseek-flash) unless a custom endpoint
      // override means the id must go to the wire verbatim.
      const picked =
        sel.model && cfg.provider === "deepseek" && !sel.baseURL
          ? normalizeModelId(sel.model)
          : sel.model;
      if (picked && picked !== cfg.model) cfg = { ...cfg, model: picked };
      if (sel.apiKey) cfg = { ...cfg, apiKey: sel.apiKey };
      if (sel.baseURL) {
        cfg = applyProfile(cfg, {
          name: "desktop-custom",
          provider: cfg.provider,
          baseURL: sel.baseURL,
          model: cfg.model,
          apiKey: cfg.apiKey,
        });
        this.endpointCustom = true;
      }
    }
    // File sandbox tier: trusted mode precomputes the read-only roots
    // (skill/plugin dirs) so confinePath stays a pure path check.
    if (sel.sandbox === "workspace" || sel.sandbox === "trusted" || sel.sandbox === "off") {
      cfg = {
        ...cfg,
        sandboxMode: sel.sandbox,
        extraReadRoots: sel.sandbox === "trusted" ? trustedReadRoots() : undefined,
      };
    }
    if (
      sel.reasoningEffort === "low" ||
      sel.reasoningEffort === "medium" ||
      sel.reasoningEffort === "high" ||
      sel.reasoningEffort === "max"
    ) {
      cfg = { ...cfg, reasoningEffort: sel.reasoningEffort };
    }
    if (cfg !== this.cfg) {
      this.cfg = cfg;
      this.adapter = undefined;
    }
  }

  private archivedFlag = false;
  /** Expert prompt mode for this session (default minimal). */
  private expertMode = false;
  /** Local-login credential (WorkBuddy vault) for token renewal, when the
   *  active provider is a plugin with an auth file source. */
  private pluginCredential?: PluginCredential;
  /** True while cfg.baseURL came from a plugin/custom selection rather
   *  than the builtin preset of cfg.provider. Plugin applies keep
   *  cfg.provider unchanged, so without this flag switching BACK to
   *  that builtin provider looks "same provider" and never resets the
   *  endpoint (observed live: DeepSeek selected, Trae gateway still used). */
  private endpointCustom = false;
  private pluginProviderId?: string;
  private pluginSupportsImages?: boolean;
  private usageIn = 0;
  private usageOut = 0;
  private usageCached = 0;
  private usageBaseIn = 0;
  private usageBaseOut = 0;
  private usageBaseCached = 0;

  /** Persist a user rename (thread/title event; last one wins) and
   *  notify the client so the sidebar row updates live. */
  rename(title: string): void {
    this.session.append({
      type: "thread/title",
      title,
    } as Omit<Event, "seq"> as Event);
    this.notify("session/update", { update: { type: "session_title", title } });
  }

  /** Persist an archive toggle (thread/archive event; last one wins). */
  archive(archived: boolean): void {
    this.archivedFlag = archived;
    this.session.append({
      type: "thread/archive",
      archived,
    } as Omit<Event, "seq"> as Event);
  }

  /** Minimal session metadata for witness/session/list. */
  summary() {
    return {
      id: this.id,
      cwd: this.cfg.cwd,
      model: this.cfg.model,
      provider: this.cfg.provider,
      permissionMode: this.cfg.permissionMode,
      reasoningEffort: this.cfg.reasoningEffort,
      running: this.running,
      archived: this.archivedFlag,
      tokensIn: this.usageBaseIn + this.usageIn,
      tokensOut: this.usageBaseOut + this.usageOut,
      tokensCached: this.usageBaseCached + this.usageCached,
    };
  }

  static fromConfig(opts: LiveSessionOptions): LiveSession {
    return new LiveSession(opts);
  }
}
