/**
 * Core contracts. Everything the model can see must be reconstructable from the
 * append-only event log. See docs/design/0001-decisions.md and 0002-decisions.md.
 */

// ---------- Branded ids ----------

export type SessionId = string & { readonly __brand: "SessionId" };
export type Seq = number & { readonly __brand: "Seq" };
export type CallId = string & { readonly __brand: "CallId" };
export type TurnId = string & { readonly __brand: "TurnId" };

export const asSeq = (n: number): Seq => n as Seq;
export const asSessionId = (s: string): SessionId => s as SessionId;
export const asCallId = (s: string): CallId => s as CallId;
export const asTurnId = (s: string): TurnId => s as TurnId;

// ---------- Model-facing blocks ----------

export type TextBlock = { type: "text"; text: string };
export type ImageBlock = { type: "image"; data: string; mimeType: string };
/** Reference an uploaded file (ADR 0017). Chat Completions wire shape:
 *  `{ type: "file", file_id: "file-api-..." }` — live-verified. */
export type FileBlock = { type: "file"; file_id: string };
export type ContentBlock = TextBlock | ImageBlock | FileBlock;

export type ToolCall = {
  id: CallId;
  name: string;
  /** Raw JSON string, exactly as the model produced it. */
  arguments: string;
};

/** A message in derived model-facing history. */
export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentBlock[] }
  | {
      role: "assistant";
      content: string | null;
      /** DeepSeek thinking mode: MUST be passed back verbatim on every later
       * request that carries `tools`, or the API returns 400. */
      reasoning_content?: string;
      tool_calls?: ToolCall[];
    }
  | { role: "tool"; tool_call_id: CallId; content: string | ContentBlock[] };

// ---------- Event log (append-only, one JSON object per JSONL line) ----------

export type PermissionMode =
  "read-only" | "workspace-write" | "danger-full-access";

/**
 * The human's answer to an approval prompt (ADR 0030).
 *
 * `feedback` is present when the user refused and typed guidance; it is handed
 * to the model verbatim so it can correct course instead of guessing.
 */
export type ApprovalAnswer = {
  decision: "accept" | "decline" | "accept_session" | "cancel";
  /** The user's own words explaining a refusal. */
  feedback?: string;
};

export type Event =
  | {
      seq: Seq;
      type: "thread/meta";
      sessionId: SessionId;
      cwd: string;
      createdAt: string;
      provider: Provider;
      model: string;
      contextWindow: number;
    }
  /** Server-generated conversation title (ADR 0016). */
  | {
      seq: Seq;
      type: "thread/title";
      title: string;
    }
  /** Archive state toggle (desktop archive action); last one wins. */
  | {
      seq: Seq;
      type: "thread/archive";
      archived: boolean;
    }
  | {
      seq: Seq;
      type: "turn/start";
      turnId: TurnId;
      trigger: "user" | "resume" | "steer";
      /** Shadow-git commit hash of the workspace BEFORE this turn (ADR 0013). */
      workspaceCommit?: string;
    }
  | {
      seq: Seq;
      type: "turn/checkpoint";
      turnId: TurnId;
      workspaceCommit: string;
    }
  | {
      seq: Seq;
      type: "item/user";
      turnId: TurnId;
      content: string | ContentBlock[];
    }
  | {
      seq: Seq;
      type: "item/assistant";
      turnId: TurnId;
      content: string | null;
      reasoning_content?: string;
      tool_calls?: ToolCall[];
      truncated?: boolean;
    }
  | {
      seq: Seq;
      type: "item/toolCall";
      turnId: TurnId;
      callId: CallId;
      name: string;
      args: string;
      started: boolean;
    }
  | {
      seq: Seq;
      type: "item/toolResult";
      turnId: TurnId;
      callId: CallId;
      ok: boolean;
      content: string;
      /** Image blocks produced by the tool (e.g. computer screenshots),
       *  replayed to the model as content blocks on later requests. */
      images?: ImageBlock[];
      meta?: Record<string, unknown>;
    }
  | {
      seq: Seq;
      type: "turn/end";
      turnId: TurnId;
      reason: "completed" | "aborted" | "error" | "budget";
      error?: string;
    }
  /** Log-only: config + tools, deliberately NOT the prompt (KV-cache stability). */
  | {
      seq: Seq;
      type: "request/header";
      provider: Provider;
      model: string;
      tools: string[];
      permissionMode: PermissionMode;
    }
  /** Masks a region of history WITHOUT deleting it. Used by compaction. */
  | {
      seq: Seq;
      type: "surface/replace";
      startSeq: Seq;
      endSeq: Seq;
      by: "compaction" | "prune";
      summary: string;
    }
  /** Time-travel rollback: events AFTER `atSeq` are hidden from the projection.
   *  Append-only invariant preserved; workspace files are restored separately
   *  by the shadow git repo (ADR 0013). */
  | {
      seq: Seq;
      type: "thread/rollback";
      atSeq: Seq;
      toTurnId: TurnId;
      workspaceCommit: string;
    }
  | {
      seq: Seq;
      type: "approval/request";
      callId: CallId;
      name: string;
      reason: string;
    }
  | {
      seq: Seq;
      type: "approval/decision";
      callId: CallId;
      decision: ApprovalDecision;
    }
  | {
      seq: Seq;
      type: "inbox/splice";
      target: "next-step" | "next-turn";
      content: string;
    }
  /** Cumulative token/cost snapshot — persisted so /status survives resume. */
  | {
      seq: Seq;
      type: "usage/record";
      turnId: TurnId;
      model: string;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      estimatedCost: number;
    };

// ---------- Stream events emitted by runTurn() ----------

export type StreamEvent =
  | { type: "agent_start"; sessionId: SessionId }
  | { type: "turn_start"; turnId: TurnId; prompt?: string }
  | { type: "text_delta"; delta: string }
  | { type: "reasoning_delta"; delta: string }
  /** Authoritative full text for the just-finished step (self-heal):
   *  if any delta was lost downstream, the client reconciles its
   *  streaming block to this at step end. */
  | { type: "text_final"; text: string }
  | { type: "reasoning_final"; text: string }
  /** Output hit the provider's max_tokens: content is truncated. ADR 0005. */
  | { type: "truncated"; finishReason: string }
  | { type: "tool_start"; callId: CallId; name: string; args: string }
  | {
      type: "tool_end";
      callId: CallId;
      name: string;
      ok: boolean;
      summary: string;
      /** Line-diff stats for write_file/edit_file results (UI "+N −M"). */
      linesAdded?: number;
      linesRemoved?: number;
    }
  | { type: "approval_request"; callId: CallId; name: string; reason: string }
  | {
      type: "turn_end";
      turnId: TurnId;
      reason: "completed" | "aborted" | "error" | "budget";
    }
  | {
      type: "agent_end";
      sessionId: SessionId;
      reason: "completed" | "aborted" | "error" | "budget";
    }
  /** Files newly created by write_file during this run. Visibility only —
   *  the harness never auto-deletes user/workspace files. */
  | { type: "files_created"; paths: string[] }
  /** The provider stream is backing off after a retryable error. */
  | {
      type: "retry";
      attempt: number;
      maxRetries: number;
      delayMs: number;
      status?: number;
    }
  /** No chunk arrived for a while: a soft "still working" heartbeat. */
  | { type: "waiting"; waitedMs: number; phase: "stream" | "tool" }
  /** Real token usage from the API (ADR 0023): prompt_tokens = context size. */
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      /** Milliseconds from request start to first content chunk. */
      firstTokenMs?: number;
    }
  /** An error classified with actionable advice. */
  | { type: "failure"; kind: string; message: string; advice: string }
  /** Server-side web tool step (ADR 0016). Display only — already executed. */
  | {
      type: "server_tool";
      kind: string;
      action: string;
      detail: string;
    }
  /** Non-fatal informational notice (e.g. a capability was downgraded). */
  | { type: "notice"; level: "info" | "warn"; message: string }
  /** Sub-agent heartbeat: one line in the TUI (ADR 0015 explore;
   *  general subagent runs reuse it with subagentId/description). */
  | {
      type: "subagent_progress";
      objective: string;
      filesRead: number;
      steps: number;
      subagentId?: string;
      description?: string;
    }
  /** Explore sub-agent finished; `answer` is its structured conclusion. */
  | {
      type: "subagent_done";
      objective: string;
      answer: string;
      filesRead: number;
      steps: number;
      ok: boolean;
    }
  /** General subagent (spawn/fork delegation) started. Display only. */
  | {
      type: "subagent_start";
      subagentId: string;
      description: string;
      mode: "spawn" | "fork";
      background: boolean;
    }
  /** General subagent run settled (foreground result or background end). */
  | {
      type: "subagent_settled";
      subagentId: string;
      description: string;
      ok: boolean;
      reason: string;
      steps: number;
    }
  /** Verification command is in progress (ADR 0033). */
  | { type: "verification_start"; command: string; kind: "gate" | "diagnostic" }
  /** Verification command completed. */
  | {
      type: "verification_end";
      command: string;
      kind: "gate" | "diagnostic";
      ok: boolean;
      durationMs: number;
    }
  | { type: "error"; message: string };

// ---------- Tool definition ----------

export type ToolResult = {
  /** Model-facing text. */
  content: string;
  /** Optional image blocks (e.g. screenshots) reaching the model next
   *  request when its modality supports images; omitted-placeholder
   *  text substitutes on text-only models. Persisted on the result event. */
  images?: ImageBlock[];
  /** Optional structured detail, never sent to the model. */
  details?: Record<string, unknown>;
  /** Tool failed (distinct from an exception). */
  isError?: boolean;
};

export type ToolContext = {
  cwd: string;
  workspaceRoot: string;
  signal: AbortSignal;
  permissionMode: PermissionMode;
  /** Emit progress (e.g. streaming partial output). */
  onUpdate?: (text: string) => void;
  /**
   * Ask the user for a one-shot approval.
   *
   * ADR 0030: returns a structured answer instead of a bare boolean so a refusal
   * can carry the user's own guidance back to the model ("不要删，改成移到 .bak"),
   * and so "cancel the whole run" is distinguishable from "no to this one".
   */
  askApproval: (
    reason: string,
    opts?: { scope?: string },
  ) => Promise<ApprovalAnswer>;
  /** Report a NEW file created by write_file (for end-of-run visibility). */
  onFileCreated?: (path: string) => void;
  /** Emit a UI-only stream event (e.g. sub-agent progress). */
  emitEvent?: (e: StreamEvent) => void;
  /** Current session (sub-agent needs a parent to nest under). */
  session?: unknown;
  /** Resolve a path and confine it to the workspace. Throws on escape. */
  resolvePath: (p: string, opts?: { mustExist?: boolean; readOnly?: boolean }) => string;
  /** Per-loop file mtime cache for Read-Before-Edit & staleness checks. */
  readTimestamps?: Map<string, number>;
};

export type ToolDef = {
  name: string;
  label: string;
  description: string;
  /** JSON Schema object (derived from Zod). */
  parameters: Record<string, unknown>;
  /** Whether this tool may run concurrently with others. */
  parallel: boolean;
  /** 'read' | 'write' | 'execute' | 'network' | 'state' */
  category: "read" | "write" | "execute" | "network" | "state";
  execute: (
    args: unknown,
    ctx: ToolContext,
  ) => Promise<ToolResult> | ToolResult;
};

// ---------- Config ----------

export type Provider =
  | "deepseek"
  | "longcat"
  | "opencode-go"
  | "openai"
  | "openrouter"
  | "siliconflow"
  | "ollama";

export type Config = {
  /** Which provider to use. See ADR 0004. */
  provider: Provider;
  apiKey: string;
  baseURL: string;
  model: string;
  contextWindow: number;
  /** Whether this provider honors `reasoning_effort` (LongCat does not). */
  supportsReasoningEffort: boolean;
  /** Whether this provider has Search/Fetch endpoints (LongCat does not). */
  supportsWebTools: boolean;
  /**
   * Whether the model accepts image input. Resolved per session by the
   * server (catalog capability); undefined = unknown (pass images
   * through). False = image blocks are replaced with an "[image
   * omitted …]" text placeholder on the wire, mirroring DSH.
   */
  supportsImages?: boolean;
  /**
   * File-tool sandbox tier (see confinePath):
   * - "workspace": paths must stay inside workspaceRoot (legacy default).
   * - "trusted": read-only access additionally allowed under
   *   extraReadRoots (skill/plugin dirs the system prompt itself points
   *   the model at); writes stay confined to the workspace.
   * - "off": any path allowed; credential files stay blocked.
   */
  sandboxMode?: "workspace" | "trusted" | "off";
  /** Read-only roots allowed outside the workspace in "trusted" mode. */
  extraReadRoots?: string[];
  /**
   * Whether commands declared in the workspace's `.harness/mcp.json`
   * may be spawned. Default false: that file is repo-authored content,
   * so merely opening an untrusted workspace must not execute its
   * commands. Opt in via HARNESS_TRUST_WORKSPACE_MCP=1 (real env only —
   * a repo .env cannot self-trust) or this config flag.
   */
  trustWorkspaceMcp?: boolean;
  permissionMode: PermissionMode;
  workspaceRoot: string;
  cwd: string;
  /** Enable DeepSeek thinking mode. */
  thinking: boolean;
  /** ADR 0036: Thinking mode policy: on (always), off (never), auto (adaptive per phase). */
  thinkingMode?: "on" | "off" | "auto";
  reasoningEffort: "low" | "medium" | "high" | "max";
  /** Fraction of contextWindow that triggers pruning. */
  compactThreshold: number;
  /** Max chars of a tool result kept inline before spilling to disk. */
  toolResultMaxChars: number;
  /** Max chars of bash output kept inline. */
  bashMaxChars: number;
  /** Max results for glob/grep. */
  searchMaxResults: number;
  /** Max parallel tool calls per batch. */
  maxParallelToolCalls: number;
  /** Tool timeout in ms. */
  toolTimeoutMs: number;
  /** Abort a stream if no chunk arrives for this long (hang detection). */
  streamIdleTimeoutMs: number;
  /**
   * How web access works (ADR 0016).
   *  - "builtin": declare DeepSeek server-side tools (`deepseek_web_search` /
   *    `deepseek_read_url`); the MODEL decides when to search, server executes.
   *  - "tools": the classic client-side `web_search` / `web_fetch` tools.
   *  - "off": no web capability at all.
   */
  webMode: "builtin" | "tools" | "off";
  /** Ask the server to return a short conversation title (builtin only). */
  requestTitle: boolean;
  /** Inject current date / locale as user meta so answers fit the user's world. */
  userMeta: boolean;
  /** Loop-detection window / repeat threshold. */
  loopWindow: number;
  loopMaxRepeats: number;
  /** Directory holding session JSONL files. */
  sessionsDir: string;
  /** Project instruction file names, in load order. */
  instructionFiles: string[];
  /** Max bytes of instruction content. */
  instructionMaxBytes: number;
  /** Master switch for TUI reasoning folding (full text still in JSONL + --json). */
  foldReasoning: boolean;
  /**
   * Max WRAPPED lines of live reasoning shown before it folds itself (ADR 0021).
   * 0 disables line-based folding. Only affects the TUI, never the event log.
   */
  thinkingMaxLines: number;
  /**
   * Pre-computed TS/JS symbol map injected into the system prompt (ADR 0029).
   * Built once at startup because it requires an async workspace scan, while
   * prompt assembly is synchronous. Empty/absent disables the section.
   */
  symbolMap?: string;
  /** Command to run before declaring a task finished (Stop Hook / Verification Gate). */
  verifyCommand?: string;
  /** Command to run after tool batches modify files (Post-Edit Diagnostics). */
  postEditCommand?: string;
  /** Max times a failed verify command may auto-reopen the task (default: 2). */
  maxVerifyRetries?: number;
  /** Provenance of verifyCommand/postEditCommand — project hooks are gated. */
  verifySource?: "project" | "env" | "explicit";
  /** Hard ceiling on cumulative tokens for one user input (0 = unlimited). */
  maxRunTokens?: number;
  /** Hard ceiling on estimated USD spend for one user input (0 = unlimited). */
  maxRunCostUsd?: number;
  /**
   * Absolute subagent delegation depth (DSH-style): the top-level
   * agent is depth 0; 1 (default) lets it spawn depth-1 children
   * that cannot delegate further. 0 disables delegation entirely.
   */
  subagentMaxDepth?: number;
};

export type ApprovalDecision =
  "accept" | "accept_session" | "decline" | "cancel";
