import type {
  AppState,
  ApprovalDecision,
  ConversationNode,
  DiffFile,
  HarnessEvent,
  MessageRole,
  SessionStatus,
  UserNode,
} from "../types/harness";

/** UI-only actions that are not part of the harness event stream. */
export type UiAction =
  | { type: "ui/select_session"; sessionId: string }
  | { type: "ui/set_adapter"; adapter: "mock" | "real" }
  | { type: "ui/set_connection"; connection: AppState["connection"] }
  | { type: "ui/set_theme"; theme: AppState["theme"] }
  | { type: "ui/set_density"; density: AppState["density"] }
  | { type: "ui/set_fonts"; uiFont?: string; codeFont?: string }
  | { type: "ui/set_model"; modelId: string }
  | { type: "ui/set_permission"; permissionId: string }
  | { type: "ui/set_provider_config"; providerId: string; baseURL: string }
  | { type: "ui/set_reasoning"; reasoningId: string }
  | { type: "ui/toggle_sidebar" }
  | { type: "ui/set_status_filter"; status: SessionStatus | null }
  | { type: "ui/set_project_filter"; project: string | null }
  | { type: "ui/pin_session"; sessionId: string; pinned: boolean }
  | { type: "ui/archive_session"; sessionId: string }
  | { type: "ui/optimistic_user"; text: string; attachments: UserNode["attachments"] }
  | { type: "ui/resolve_approval"; approvalId: string; decision: ApprovalDecision }
  | { type: "ui/set_error_banner"; message: string | null }
  | { type: "ui/settle_streaming" }
  | { type: "ui/clear_nodes" }
  | { type: "ui/reset" };

export type Action = HarnessEvent | UiAction;

let keyCounter = 0;
const nextKey = (prefix: string) => `${prefix}-${++keyCounter}`;

/** Collapse repeated identical errors produced by retry attempts. */
function pushNode(nodes: ConversationNode[], node: ConversationNode): ConversationNode[] {
  const last = nodes[nodes.length - 1];
  if (node.kind === "error" && last?.kind === "error" && last.message === node.message) {
    return nodes;
  }
  return [...nodes, node];
}

function patchSession(
  state: AppState,
  sessionId: string,
  patch: Partial<AppState["sessions"][string]>,
): AppState {
  const existing = state.sessions[sessionId];
  if (!existing) return state;
  return {
    ...state,
    sessions: {
      ...state.sessions,
      [sessionId]: { ...existing, ...patch, updatedAt: Date.now() },
    },
  };
}

function isHarnessEvent(action: Action): action is HarnessEvent {
  return !action.type.startsWith("ui/");
}

export function reducer(state: AppState, action: Action): AppState {
  if (!isHarnessEvent(action)) return uiReducer(state, action);

  // Only mutate the timeline for the active session; other sessions keep their
  // summary-level state (status, tokens) but not their transcript.
  const isActive = (sessionId: string) => state.activeId === sessionId;

  switch (action.type) {
    case "session_created": {
      if (state.sessions[action.sessionId]) return state;
      return {
        ...state,
        sessions: {
          ...state.sessions,
          [action.sessionId]: {
            sessionId: action.sessionId,
            title: action.title,
            project: action.project,
            cwd: action.cwd,
            model: action.model,
            status: "idle",
            pinned: false,
            createdAt: action.at,
            updatedAt: action.at,
            diff: [],
            tokensIn: 0,
            tokensOut: 0,
          },
        },
        order: [action.sessionId, ...state.order],
        activeId: state.activeId ?? action.sessionId,
        connection: "open",
      };
    }

    case "status_change": {
      const next = patchSession(state, action.sessionId, { status: action.status });
      const running = action.status === "running";
      return {
        ...next,
        runStartedAt: isActive(action.sessionId)
          ? running
            ? state.runStartedAt ?? action.at
            : null
          : state.runStartedAt,
      };
    }

    case "message_delta": {
      if (!isActive(action.sessionId)) return state;
      const nodes = state.nodes;
      const last = nodes[nodes.length - 1];

      if (action.channel === "reasoning") {
        // Append only to the same reasoning run; a rotated id starts a new block.
        if (
          last?.kind === "reasoning" &&
          last.streaming &&
          last.messageId === action.messageId
        ) {
          return {
            ...state,
            nodes: [...nodes.slice(0, -1), { ...last, text: last.text + action.delta }],
          };
        }
        return {
          ...state,
          nodes: pushNode(nodes, {
            kind: "reasoning",
            key: nextKey("reasoning"),
            messageId: action.messageId,
            text: action.delta,
            streaming: true,
            at: action.at,
          }),
        };
      }

      if (action.role === "user") {
        // Consecutive user deltas fold into the last node (replay chunks);
        // separate them readably instead of concatenating mid-sentence.
        if (last?.kind === "user") {
          const sep = last.text.endsWith("\n") ? "" : "\n\n";
          return {
            ...state,
            nodes: [...nodes.slice(0, -1), { ...last, text: last.text + sep + action.delta }],
          };
        }
        return {
          ...state,
          nodes: pushNode(nodes, {
            kind: "user",
            key: nextKey("user"),
            text: action.delta,
            attachments: [],
            at: action.at,
          }),
        };
      }

      if (last?.kind === "assistant" && last.streaming && last.messageId === action.messageId) {
        return {
          ...state,
          nodes: [...nodes.slice(0, -1), { ...last, text: last.text + action.delta }],
        };
      }
      return {
        ...state,
        nodes: pushNode(nodes, {
          kind: "assistant",
          key: nextKey("assistant"),
          messageId: action.messageId,
          text: action.delta,
          streaming: true,
          at: action.at,
        }),
      };
    }

    case "tool_call_start": {
      if (!isActive(action.sessionId)) return state;
      return {
        ...state,
        nodes: pushNode(state.nodes, {
          kind: "tool",
          key: nextKey("tool"),
          callId: action.callId,
          name: action.name,
          args: action.args,
          output: "",
          status: "running",
          at: action.at,
        }),
      };
    }

    case "tool_call_delta": {
      if (!isActive(action.sessionId)) return state;
      return {
        ...state,
        nodes: state.nodes.map((n) =>
          n.kind === "tool" && n.callId === action.callId
            ? { ...n, output: n.output + action.chunk }
            : n,
        ),
      };
    }

    case "tool_call_end": {
      if (!isActive(action.sessionId)) return state;
      const status = action.summary === "aborted" ? "aborted" : action.ok ? "ok" : "failed";
      return {
        ...state,
        nodes: state.nodes.map((n) =>
          n.kind === "tool" && n.callId === action.callId
            ? {
                ...n,
                status,
                summary: action.summary,
                durationMs: action.durationMs,
              }
            : n,
        ),
      };
    }

    case "approval_request": {
      if (!isActive(action.sessionId)) {
        return patchSession(state, action.sessionId, { status: "awaiting_approval" });
      }
      const withNode = pushNode(state.nodes, {
        kind: "approval",
        key: nextKey("approval"),
        approvalId: action.approvalId,
        callId: action.callId,
        toolName: action.toolName,
        reason: action.reason,
        danger: action.danger,
        status: "waiting",
        at: action.at,
      });
      const next = patchSession(state, action.sessionId, { status: "awaiting_approval" });
      return { ...next, nodes: withNode };
    }

    case "approval_resolved": {
      const nodes = state.nodes.map((n) =>
        n.kind === "approval" && n.approvalId === action.approvalId
          ? { ...n, status: "resolved" as const, decision: action.decision }
          : n,
      );
      const session = state.sessions[action.sessionId];
      const next =
        session && session.status === "awaiting_approval"
          ? patchSession(state, action.sessionId, { status: "running" })
          : state;
      return { ...next, nodes };
    }

    case "diff_updated": {
      const next = patchSession(state, action.sessionId, { diff: action.files });
      return next;
    }

    case "terminal_created": {
      return {
        ...state,
        activeTerminalId: state.activeTerminalId ?? action.terminalId,
        terminals:
          action.terminalId in state.terminals
            ? state.terminals
            : { ...state.terminals, [action.terminalId]: [] },
      };
    }

    case "terminal_output": {
      const buf = state.terminals[action.terminalId] ?? [];
      return {
        ...state,
        activeTerminalId: state.activeTerminalId ?? action.terminalId,
        terminals: { ...state.terminals, [action.terminalId]: [...buf, action.data] },
      };
    }

    case "error": {
      const next = patchSession(state, action.sessionId, { status: "failed" });
      if (!isActive(action.sessionId)) return next;
      return {
        ...next,
        nodes: pushNode(state.nodes, {
          kind: "error",
          key: nextKey("error"),
          message: action.message,
          advice: action.advice,
          retryable: action.retryable,
          at: action.at,
        }),
      };
    }

    default:
      return state;
  }
}

function uiReducer(state: AppState, action: UiAction): AppState {
  switch (action.type) {
    case "ui/select_session":
      return { ...state, activeId: action.sessionId, nodes: [] };

    case "ui/set_adapter":
      // Switching transports must not mix two event streams: drop every
      // session, transcript and terminal buffer, then let the new adapter
      // repopulate from scratch.
      return {
        ...state,
        adapter: action.adapter,
        connection: "connecting",
        sessions: {},
        order: [],
        activeId: null,
        nodes: [],
        terminals: {},
        activeTerminalId: null,
        runStartedAt: null,
        errorBanner: null,
      };

    case "ui/set_connection":
      return { ...state, connection: action.connection };

    case "ui/set_theme":
      return { ...state, theme: action.theme };

    case "ui/set_density":
      return { ...state, density: action.density };

    case "ui/set_fonts":
      return {
        ...state,
        uiFont: action.uiFont ?? state.uiFont,
        codeFont: action.codeFont ?? state.codeFont,
      };

    case "ui/set_model":
      return { ...state, modelId: action.modelId };

    case "ui/set_permission":
      return { ...state, permissionId: action.permissionId };

    case "ui/set_provider_config":
      return {
        ...state,
        providerId: action.providerId,
        providerBaseURL: action.baseURL,
      };

    case "ui/set_reasoning":
      return { ...state, reasoningId: action.reasoningId };

    case "ui/toggle_sidebar":
      return { ...state, sidebarCollapsed: !state.sidebarCollapsed };

    case "ui/set_status_filter":
      return { ...state, statusFilter: action.status };

    case "ui/set_project_filter":
      return { ...state, projectFilter: action.project };

    case "ui/pin_session":
      return patchSession(state, action.sessionId, { pinned: action.pinned });

    case "ui/archive_session": {
      const next = patchSession(state, action.sessionId, { status: "archived" });
      return next;
    }

    case "ui/optimistic_user":
      return {
        ...state,
        nodes: [
          ...state.nodes,
          {
            kind: "user",
            key: nextKey("user"),
            text: action.text,
            attachments: action.attachments,
            at: Date.now(),
          },
        ],
        runStartedAt: Date.now(),
      };

    case "ui/resolve_approval":
      return {
        ...state,
        nodes: state.nodes.map((n) =>
          n.kind === "approval" && n.approvalId === action.approvalId
            ? { ...n, status: "resolved" as const, decision: action.decision }
            : n,
        ),
      };

    case "ui/set_error_banner":
      return { ...state, errorBanner: action.message };

    case "ui/settle_streaming":
      return { ...state, nodes: settleStreaming(state.nodes), runStartedAt: null };

    case "ui/clear_nodes":
      return { ...state, nodes: [], runStartedAt: null };

    case "ui/reset":
      return { ...state, nodes: [], terminals: {} };

    default:
      return state;
  }
}

/** Freeze streaming flags when a run ends so the caret disappears. */
export function settleStreaming(nodes: ConversationNode[]): ConversationNode[] {
  return nodes.map((n) => {
    if (n.kind === "assistant" || n.kind === "reasoning") {
      return n.streaming ? { ...n, streaming: false } : n;
    }
    if (n.kind === "tool" && n.status === "running") {
      return { ...n, status: "ok" as const };
    }
    return n;
  });
}

export type { MessageRole, DiffFile };
