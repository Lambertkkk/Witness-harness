import {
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
    }
  | { type: "status_change"; sessionId: string; status: SessionStatus; at: number }
  | {
      type: "message_delta";
      sessionId: string;
      messageId: string;
      role: MessageRole;
      channel: MessageChannel;
      delta: string;
      at: number;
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
    }
  | {
      type: "approval_request";
      sessionId: string;
      approvalId: string;
      callId: string;
      toolName: string;
      reason: string;
      danger: boolean;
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
  | { type: "terminal_created"; terminalId: string; at: number }
  | { type: "terminal_output"; terminalId: string; data: string; at: number }
  | {
      type: "error";
      sessionId: string;
      message: string;
      advice?: string;
      retryable: boolean;
      at: number;
    };

export type HarnessEventType = HarnessEvent["type"];

/* ------------------------------ domain ------------------------------ */

export interface FileAttachment {
  path: string;
  name: string;
  kind: "file" | "folder";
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
  status: "waiting" | "resolved";
  decision?: ApprovalDecision;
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
  diff: DiffFile[];
  tokensIn: number;
  tokensOut: number;
}

export interface AppState {
  /** Adapter currently feeding the UI. */
  adapter: "mock" | "real";
  connection: "connecting" | "open" | "closed";
  sessions: Record<string, SessionSummary>;
  order: string[];
  activeId: string | null;
  /** Conversation timeline for the ACTIVE session only (kept small). */
  nodes: ConversationNode[];
  /** Terminal buffers keyed by terminalId. */
  terminals: Record<string, string[]>;
  /** The terminal the UI should render; the first one created wins. */
  activeTerminalId: string | null;
  /** Sidebar filter: null means "all". */
  statusFilter: SessionStatus | null;
  projectFilter: string | null;
  /** UI prefs. */
  theme: "dark" | "light";
  density: "compact" | "comfortable";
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
  /** Custom endpoint URL override for the selected provider ("" = preset default). */
  providerBaseURL: string;
  sidebarCollapsed: boolean;
  /** Runtime indicator. */
  runStartedAt: number | null;
  errorBanner: string | null;
}

export const EMPTY_STATE: AppState = {
  adapter: "mock",
  connection: "connecting",
  sessions: {},
  order: [],
  activeId: null,
  nodes: [],
  terminals: {},
  activeTerminalId: null,
  statusFilter: null,
  projectFilter: null,
  theme: "dark",
  density: "comfortable",
  uiFont: "Inter",
  codeFont: "JetBrains Mono",
  modelId: DEFAULT_MODEL_ID,
  permissionId: DEFAULT_PERMISSION_ID,
  providerId: DEFAULT_PROVIDER_ID,
  reasoningId: DEFAULT_REASONING_ID,
  providerBaseURL: "",
  sidebarCollapsed: false,
  runStartedAt: null,
  errorBanner: null,
};
