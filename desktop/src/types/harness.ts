import {
  DEFAULT_MODE_ID,
  DEFAULT_MODEL_ID,
  DEFAULT_PERMISSION_ID,
  DEFAULT_PROVIDER_ID,
  DEFAULT_REASONING_ID,
} from "../lib/models";

/** ==========================================================================
 * Harness protocol domain model.
 *
 * Single source of truth: one event stream drives the whole UI through a pure
 * reducer. No component may hold literal sample data.
 * ========================================================================== */

export type SessionStatus =
  | "idle"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "archived";

export type ApprovalDecision = "accept" | "decline" | "accept_session" | "cancel";

export type MessageRole = "user" | "assistant";

/** Reasoning vs. visible text share the delta channel but render differently. */
export type MessageChannel = "text" | "reasoning";

export interface DiffFile {
  path: string;
  status: "added" | "modified" | "deleted" | "unknown";
  patch: string;
  additions: number;
  deletions: number;
}

/* ------------------------------ events ------------------------------ */

export type HarnessEvent =
  | {
      type: "session_created";
      sessionId: string;
      title: string;
      project: string;
      cwd: string;
      model: string;
      at: number;
      /** Content-search snippet to show under the title (optional). */
      snippet?: string;
      /** Persisted archive state from the server (optional). */
      archived?: boolean;
      /** Persisted cumulative token totals (optional). */
      tokensIn?: number;
      tokensOut?: number;
      tokensCached?: number;
      /** True until the first message lands (sidebar hides empty sessions). */
      empty?: boolean;
      /** Server-side session log path (for "reveal in file manager"). */
      file?: string;
      /** Make this session active immediately (default: only if none active). */
      activate?: boolean;
    }
  | { type: "status_change"; sessionId: string; status: SessionStatus; at: number }
  | {
      /** Resume of `sessionId` failed; the adapter fell back to
       *  `previousId` — switch the view back to it. */
      type: "resume_failed";
      sessionId: string;
      previousId: string;
      /** Server error message for the failed resume, surfaced as an
       *  error node on the fallback session's view. */
      reason?: string;
      at?: number;
    }
  | { type: "session_title_changed"; sessionId: string; title: string; at: number }
  | {
      type: "message_delta";
      sessionId: string;
      messageId: string;
      role: MessageRole;
      channel: MessageChannel;
      delta: string;
      at: number;
      /** User-message attachments (live optimistic echo + history
       *  replay), rendered as chips/thumbnails on the user node. */
      attachments?: FileAttachment[];
    }
  | {
      type: "tool_call_start";
      sessionId: string;
      callId: string;
      name: string;
      args: string;
      at: number;
    }
  | { type: "tool_call_delta"; sessionId: string; callId: string; chunk: string; at: number }
  | {
      type: "tool_call_end";
      sessionId: string;
      callId: string;
      ok: boolean;
      summary: string;
      durationMs: number;
      at: number;
      /** Line-diff stats for write_file/edit_file ("+N −M" file rows). */
      linesAdded?: number;
      linesRemoved?: number;
    }
  | {
      type: "approval_request";
      sessionId: string;
      approvalId: string;
      callId: string;
      toolName: string;
      reason: string;
      danger: boolean;
      turnId?: string;
      at: number;
    }
  | {
      type: "approval_resolved";
      sessionId: string;
      approvalId: string;
      decision: ApprovalDecision;
      at: number;
    }
  | { type: "diff_updated"; sessionId: string; files: DiffFile[]; at: number }
  | {
      type: "notice";
      sessionId: string;
      level: "info" | "warn";
      message: string;
      at: number;
    }
  | {
      type: "usage";
      sessionId: string;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      firstTokenMs?: number;
      at: number;
    }
  | { type: "files_created"; sessionId: string; paths: string[]; at: number }
  /** Authoritative step-final text (self-heal for lost deltas). */
  | { type: "text_final"; sessionId: string; text: string; at: number }
  | { type: "reasoning_final"; sessionId: string; text: string; at: number }
  | {
      type: "todos_changed";
      sessionId: string;
      todos: Array<{ content: string; status: string }>;
      at: number;
    }
  | { type: "terminal_created"; terminalId: string; at: number }
  | { type: "terminal_closed"; terminalId: string }
  | { type: "terminal_activated"; terminalId: string }
  | { type: "browser_open_requested" }
  | {
      type: "error";
      sessionId: string;
      message: string;
      advice?: string;
      retryable: boolean;
      at: number;
      /** Transport-level failure (handshake/server exit): the store
       *  flips connection to "closed" ONLY for these. App-level errors
       *  with an empty sessionId must not mark a healthy socket dead. */
      transport?: boolean;
      /** Server-side fatal turn error (the turn died): marks the
       *  session "failed". Adapter-local request failures must NOT
       *  set this — they don't kill the session. */
      fatal?: boolean;
    }
  /** The persisted session list has been fully emitted; pin-write
   *  gating keys off this (the handshake creates a fresh session
   *  BEFORE listing, so "sessions non-empty" is not a safe signal). */
  | { type: "sessions_listed" }
  | {
      /** Resume paging metadata: total derived messages, whether
       *  older pages exist, and the oldest index currently held. */
      type: "history_page";
      sessionId: string;
      total: number;
      hasMore: boolean;
      oldestIndex: number;
    }
  | {
      /** An older history page (already mapped to UI events) to fold
       *  in BEFORE the current nodes, preserving scroll position. */
      type: "history_prepend";
      sessionId: string;
      events: HarnessEvent[];
      total: number;
      hasMore: boolean;
      oldestIndex: number;
    };

export type HarnessEventType = HarnessEvent["type"];

/* ------------------------------ domain ------------------------------ */

/** One queued file annotation (optionally pinned to a diff line). */
export interface FileAnnotation {
  text: string;
  /** New-file line number in the diff, when pinned from a diff row. */
  line?: number;
}

/** Declarative OpenAI-compatible provider a plugin can register. */
export interface PluginProviderInfo {
  id: string;
  label: string;
  baseURL: string;
  defaultModel: string;
  keyEnv: string;
  keyHint: string;
  keyUrl: string;
  models: Array<{ id: string; label: string; hint: string; supportsImages?: boolean }>;
  /** Local login-file credential source (token resolved server-side). */
  auth?: { file: string; format: "raw" | "json"; field?: string };
  /** True when the auth file exists on this machine right now. */
  authAvailable?: boolean;
}

/** One discovered plugin manifest (.harness/plugins/<dir>/plugin.json). */
export interface PluginSummary {
  name: string;
  version: string;
  description: string;
  path: string;
  source: "workspace" | "user" | "bundled";
  provider?: PluginProviderInfo;
  /** Skill payload declared by the manifest (`skill: { dir }`). */
  skill?: { dir: string };
  /** False when disabled in the Plugins panel (models not surfaced). */
  enabled?: boolean;
}

/** One discovered skill package with its panel enable state. */
export interface SkillSummary {
  name: string;
  description: string;
  dir: string;
  enabled: boolean;
}

/** One MCP server configured in .harness/mcp.json (env values never shown). */
export interface McpServerSummary {
  name: string;
  command: string;
  /** Remote HTTP MCP endpoint (streamableHttp entries have no command). */
  url?: string;
  args: string[];
  envKeys: string[];
  /** null = connection not probed yet. */
  connected: boolean | null;
  toolCount: number;
  error?: string;
  /** Config file this entry came from. */
  source: "workspace" | "user" | "workbuddy" | "codebuddy" | "bundled";
}

export interface McpListResult {
  servers: McpServerSummary[];
  configError?: string;
}

/** Result of a confined workspace file read (preview panel). */
export interface FileReadResult {
  kind: "text" | "pdf" | "docx" | "image" | "binary";
  absPath: string;
  size: number;
  content?: string;
  truncated?: boolean;
}

export interface FileAttachment {
  path: string;
  name: string;
  kind: "file" | "folder" | "image";
  /** Inline image bytes (history replay from the session log, where
   *  the original file path may no longer exist). */
  dataUrl?: string;
}

export interface TextBlock {
  kind: "text";
  text: string;
}

export interface CodeBlockModel {
  kind: "code";
  lang: string;
  code: string;
}

export type ContentBlock = TextBlock | CodeBlockModel;

export interface UserNode {
  kind: "user";
  key: string;
  text: string;
  attachments: FileAttachment[];
  at: number;
}

export interface AssistantNode {
  kind: "assistant";
  key: string;
  messageId: string;
  text: string;
  streaming: boolean;
  at: number;
}

export interface ReasoningNode {
  kind: "reasoning";
  key: string;
  messageId: string;
  text: string;
  streaming: boolean;
  at: number;
}

export type ToolStatus = "running" | "ok" | "failed" | "aborted";

export interface ToolNode {
  kind: "tool";
  key: string;
  callId: string;
  name: string;
  args: string;
  output: string;
  status: ToolStatus;
  durationMs?: number;
  summary?: string;
  /** Line-diff stats (write_file/edit_file only). */
  linesAdded?: number;
  linesRemoved?: number;
  at: number;
}

export interface ApprovalNode {
  kind: "approval";
  key: string;
  approvalId: string;
  callId: string;
  toolName: string;
  reason: string;
  danger: boolean;
  turnId?: string;
  status: "waiting" | "resolved";
  decision?: ApprovalDecision;
  at: number;
}

/** Deliverable files created by a turn (inline card under the reply). */
export interface FilesNode {
  kind: "files";
  key: string;
  paths: string[];
  at: number;
}

export interface NoticeNode {
  kind: "notice";
  key: string;
  level: "info" | "warn";
  message: string;
  at: number;
}

export interface ErrorNode {
  kind: "error";
  key: string;
  message: string;
  advice?: string;
  retryable: boolean;
  at: number;
}

export type ConversationNode =
  | UserNode
  | AssistantNode
  | ReasoningNode
  | ToolNode
  | ApprovalNode
  | FilesNode
  | NoticeNode
  | ErrorNode;

export interface SessionSummary {
  sessionId: string;
  title: string;
  project: string;
  cwd: string;
  model: string;
  status: SessionStatus;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  /** Content-search snippet, when this entry came from a text search. */
  snippet?: string;
  /** Archived on the server (hidden from the list unless searching). */
  archived?: boolean;
  /** No message yet — hidden from the sidebar until the first exchange. */
  empty?: boolean;
  /** Server-side session log path, when the list provided one. */
  file?: string;
  /** Marked unread from the session menu (local-only, cleared on open). */
  unread?: boolean;
  diff: DiffFile[];
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
}

export interface AppState {
  /** The one transport feeding the UI (mock mode was removed). */
  adapter: "real";
  connection: "connecting" | "open" | "closed";
  sessions: Record<string, SessionSummary>;
  order: string[];
  activeId: string | null;
  /** Conversation timeline for the ACTIVE session only (kept small). */
  nodes: ConversationNode[];
  /** Created PTY ids in creation order (panel tabs); excludes mirror buffers. */
  terminalIds: string[];
  /** The terminal the UI renders; newest created wins, user can switch. */
  activeTerminalId: string | null;
  /** Monotonic counter: bumped when the model asks to drive the browser,
   *  so the shell opens the browser panel (see App effect). */
  browserOpenSeq: number;
  /** Bumped when the transcript asks to surface the terminal panel
   *  (inline terminal card "在终端运行"); App opens dock/bottom. */
  terminalOpenSeq: number;
  /** Sidebar filter: null means "all". */
  /** UI prefs. */
  theme:
    | "dark"
    | "light"
    | "paper"
    | "swiss"
    | "graphite"
    | "industry"
    | "grid"
    | "codex";
  density: "compact" | "comfortable";
  /** Conversation prose size: sm 16px / md 18px (default) / lg 20px. */
  proseSize: "sm" | "md" | "lg";
  uiFont: string;
  codeFont: string;
  /** Selected model id (see lib/models MODELS); sent with each prompt. */
  modelId: string;
  /** Selected permission id (chat/agent/full); sent with each prompt. */
  permissionId: string;
  /** Selected provider preset id (deepseek/longcat/openai/.../custom). */
  providerId: string;
  /** Reasoning effort level id (low/medium/high/max); sent with each prompt. */
  reasoningId: string;
  /** Prompt mode id (minimal/expert); sent with each prompt. Expert adds
   *  the server-side expert prompt section — the only difference. */
  modeId: string;
  /** Default model for NEW sessions (Settings → 模型服务可设).
   *  The composer selection (modelId) still governs prompts in
   *  already-open sessions; setting a default also selects it. */
  defaultModelId: string;
  defaultProviderId: string;
  /** Custom endpoint URL override for the selected provider ("" = preset default). */
  providerBaseURL: string;
  /** Provider the saved custom endpoint belongs to ("" = legacy/unowned:
   *  never sent to any provider — a leftover endpoint from another
   *  provider once routed DeepSeek selections to the Trae gateway). */
  providerBaseURLOwner: string;
  /** File sandbox tier sent with each prompt: "workspace" confines file
   *  tools to the workspace, "trusted" (default) additionally allows
   *  read-only access to skill/plugin dirs, "off" lifts confinement. */
  sandboxMode: SandboxMode;
  /** Model-driven browser ops auto-open the dock browser panel.
   *  False (default) = the model browses/views screenshots in the
   *  background without popping the panel over the conversation. */
  browserAutoOpen: boolean;
  /** Region-screenshot hotkey registered in main (primary Ctrl+Alt+Shift+A). */
  screenshotHotkey: boolean;
  /** Closing the window minimizes to the system tray (app keeps
   *  running in the background) instead of quitting. Default on;
   *  mirrored into main via app:set-close-to-tray. */
  closeToTray: boolean;
  /** Per-file annotations queued for the next prompt (ChangesPanel → Composer). */
  annotations: Record<string, FileAnnotation[]>;
  sidebarCollapsed: boolean;
  /** Runtime indicator. */
  runStartedAt: number | null;
  errorBanner: string | null;
  /** Latest per-request usage for the ACTIVE session (status bar meters). */
  lastUsage: {
    input: number;
    output: number;
    cached: number;
    /** Completion tokens/sec over the last request window. */
    speed: number;
    /** Time to first token on the last request (ms), when reported. */
    ttft?: number;
    at: number;
  } | null;
  /** Current turn's todo list (Progress panel). */
  todos: Array<{ content: string; status: string }>;
  /** True between selecting a session and its replay page landing —
   *  drives the skeleton instead of a Welcome flash. New-session
   *  creation never sets it, so it lands straight on Welcome. */
  resuming: boolean;
  /** History paging for the ACTIVE session transcript: total derived
   *  messages on the server, whether older pages remain, and the
   *  oldest message index currently rendered. */
  historyTotal: number;
  historyHasMore: boolean;
  historyOldest: number | null;
  /** True once the persisted session list finished emitting (pin
   *  persistence must not write before this point). */
  listed: boolean;
}

export type SandboxMode = "workspace" | "trusted" | "off";

export const EMPTY_STATE: AppState = {
  adapter: "real",
  connection: "connecting",
  sessions: {},
  order: [],
  activeId: null,
  nodes: [],
  terminalIds: [],
  activeTerminalId: null,
  browserOpenSeq: 0,
  terminalOpenSeq: 0,
  browserAutoOpen: false,
  screenshotHotkey: true,
  closeToTray: true,
  theme: "light",
  density: "comfortable",
  proseSize: "md",
  uiFont: "Inter",
  codeFont: "JetBrains Mono",
  modelId: DEFAULT_MODEL_ID,
  permissionId: DEFAULT_PERMISSION_ID,
  providerId: DEFAULT_PROVIDER_ID,
  reasoningId: DEFAULT_REASONING_ID,
  modeId: DEFAULT_MODE_ID,
  defaultModelId: DEFAULT_MODEL_ID,
  defaultProviderId: DEFAULT_PROVIDER_ID,
  providerBaseURL: "",
  providerBaseURLOwner: "",
  sandboxMode: "trusted",
  annotations: {},
  sidebarCollapsed: false,
  runStartedAt: null,
  errorBanner: null,
  lastUsage: null,
  todos: [],
  historyTotal: 0,
  historyHasMore: false,
  historyOldest: null,
  resuming: false,
  listed: false,
};
