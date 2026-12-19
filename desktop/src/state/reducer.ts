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
  | { type: "ui/set_connection"; connection: AppState["connection"] }
  | { type: "ui/set_theme"; theme: AppState["theme"] }
  | { type: "ui/set_density"; density: AppState["density"] }
  | { type: "ui/set_prose_size"; proseSize: AppState["proseSize"] }
  | { type: "ui/set_fonts"; uiFont?: string; codeFont?: string }
  | { type: "ui/set_model"; modelId: string }
  | { type: "ui/set_permission"; permissionId: string }
  | { type: "ui/set_sandbox"; sandboxMode: AppState["sandboxMode"] }
  | { type: "ui/set_browser_auto_open"; autoOpen: boolean }
  | { type: "ui/set_screenshot_hotkey"; enabled: boolean }
  | { type: "ui/set_close_to_tray"; enabled: boolean }
  | { type: "ui/request_terminal_open" }
  | { type: "ui/set_provider_config"; providerId: string; baseURL: string }
  | { type: "ui/set_reasoning"; reasoningId: string }
  | { type: "ui/set_mode"; modeId: string }
  | { type: "ui/set_default_model"; providerId: string; modelId: string }
  | { type: "ui/add_annotation"; path: string; text: string; line?: number }
  | { type: "ui/remove_annotation"; path: string; index: number }
  | { type: "ui/clear_annotations" }
  | { type: "ui/toggle_sidebar" }
  | { type: "ui/pin_session"; sessionId: string; pinned: boolean }
  | { type: "ui/archive_session"; sessionId: string; archived: boolean }
  | { type: "ui/rename_session"; sessionId: string; title: string }
  | { type: "ui/unread_session"; sessionId: string; unread: boolean }
  | { type: "ui/optimistic_user"; text: string; attachments: UserNode["attachments"] }
  | { type: "ui/resolve_approval"; approvalId: string; decision: ApprovalDecision }
  | { type: "ui/set_error_banner"; message: string | null }
  | { type: "ui/settle_streaming" }
  | { type: "ui/clear_search_snippets" }
  | {
      /** Full-text search hit merge: upserts the summary + snippet
       *  WITHOUT session_created's side effects (order front,
       *  activeId grab, connection flip) — a background search must
       *  never change which session is viewed or resurrect a dead
       *  connection. */
      type: "ui/search_hit";
      sessionId: string;
      title: string;
      project: string;
      cwd: string;
      model: string;
      snippet?: string;
      at: number;
    }
  | { type: "ui/clear_nodes" }
  | { type: "ui/reset" };

export type Action = HarnessEvent | UiAction;

let keyCounter = 0;
const nextKey = (prefix: string) => `${prefix}-${++keyCounter}`;

/**
 * Collapse repeated identical errors/notices produced by retry
 * attempts (the adapter backoff re-emits the same notice per SOLO
 * function; duplicates in a row would just be wall noise).
 */
function pushNode(nodes: ConversationNode[], node: ConversationNode): ConversationNode[] {
  const last = nodes[nodes.length - 1];
  if (
    (node.kind === "error" || node.kind === "notice") &&
    last?.kind === node.kind &&
    last.message === node.message
  ) {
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
  // No implicit updatedAt bump: most patches (usage counters, diff,
  // unread flags) are not user-visible activity, and stamping
  // Date.now() on every one re-sorted the sidebar constantly during
  // streaming. Callers representing real activity pass updatedAt.
  return {
    ...state,
    sessions: {
      ...state.sessions,
      [sessionId]: { ...existing, ...patch },
    },
  };
}

/**
 * A thinking/text block ends when the next phase begins. Without this,
 * replayed history leaves every reasoning node `streaming: true`
 * forever (spinners on finished thinking, groups stuck expanded);
 * the run-end settle only ever ran for the active live turn.
 */
function settleEndedBlocks(
  nodes: ConversationNode[],
  opts: { assistant: boolean },
): ConversationNode[] {
  return nodes.map((n) => {
    if (n.kind === "reasoning" && n.streaming) return { ...n, streaming: false };
    if (opts.assistant && n.kind === "assistant" && n.streaming) {
      return { ...n, streaming: false };
    }
    return n;
  });
}

function isHarnessEvent(action: Action): action is HarnessEvent {
  return !action.type.startsWith("ui/");
}

/**
 * Per-active-session view state that must never leak across a session
 * switch: transcript, run clock, todos, queued annotations, history
 * paging and last-usage meters. Used wherever the active session
 * changes (select, activate-new-session, clear, reset) — previously
 * each site cleared a different subset, so e.g. switching away from a
 * running session left the new session showing "运行中" forever.
 */
function sessionViewReset(): Pick<
  AppState,
  | "nodes"
  | "runStartedAt"
  | "todos"
  | "annotations"
  | "historyTotal"
  | "historyHasMore"
  | "historyOldest"
  | "lastUsage"
  | "resuming"
> {
  return {
    nodes: [],
    runStartedAt: null,
    todos: [],
    annotations: {},
    historyTotal: 0,
    historyHasMore: false,
    historyOldest: null,
    lastUsage: null,
    resuming: false,
  };
}

export function reducer(state: AppState, action: Action): AppState {
  if (!isHarnessEvent(action)) return uiReducer(state, action);

  // Only mutate the timeline for the active session; other sessions keep their
  // summary-level state (status, tokens) but not their transcript.
  const isActive = (sessionId: string) => state.activeId === sessionId;

  // First content in a session makes it real history (sidebar visibility).
  if (action.type === "message_delta" && state.sessions[action.sessionId]?.empty) {
    state = patchSession(state, action.sessionId, { empty: false, updatedAt: action.at });
  }

  switch (action.type) {
    case "session_created": {
      const existing = state.sessions[action.sessionId];
      if (existing) {
        // Already known: a later emit may carry a fresh search snippet
        // and/or the persisted archive state.
        // `!==` (not truthiness) so a snippet-less re-list CLEARS a
        // stale search snippet instead of leaving it forever.
        const snippetChanged = action.snippet !== existing.snippet;
        const archivedChanged =
          action.archived !== undefined && action.archived !== existing.archived;
        const tokensChanged =
          (action.tokensIn !== undefined && action.tokensIn !== existing.tokensIn) ||
          (action.tokensOut !== undefined && action.tokensOut !== existing.tokensOut) ||
          (action.tokensCached !== undefined &&
            action.tokensCached !== existing.tokensCached);
        const fileChanged = !!action.file && action.file !== existing.file;
        if (!snippetChanged && !archivedChanged && !tokensChanged && !fileChanged)
          return state;
        return {
          ...state,
          sessions: {
            ...state.sessions,
            [action.sessionId]: {
              ...existing,
              ...(snippetChanged ? { snippet: action.snippet } : {}),
              ...(archivedChanged ? { archived: action.archived } : {}),
              ...(fileChanged ? { file: action.file } : {}),
              ...(action.tokensIn !== undefined ? { tokensIn: action.tokensIn } : {}),
              ...(action.tokensOut !== undefined ? { tokensOut: action.tokensOut } : {}),
              ...(action.tokensCached !== undefined
                ? { tokensCached: action.tokensCached }
                : {}),
            },
          },
        };
      }
      return {
        ...state,
        // Activating a brand-new session (incl. server-reconnect
        // handshake, which mints a fresh id) must not inherit the
        // previous session's transcript/state under the new id.
        ...(action.activate && state.activeId !== action.sessionId
          ? sessionViewReset()
          : {}),
        sessions: {
          ...state.sessions,
          [action.sessionId]: {
            sessionId: action.sessionId,
            title: action.title,
            project: action.project,
            cwd: action.cwd,
            model: action.model,
            snippet: action.snippet,
            archived: action.archived ?? false,
            empty: action.empty ?? false,
            file: action.file,
            status: "idle",
            pinned: false,
            createdAt: action.at,
            updatedAt: action.at,
            diff: [],
            tokensIn: action.tokensIn ?? 0,
            tokensOut: action.tokensOut ?? 0,
            tokensCached: action.tokensCached ?? 0,
          },
        },
        order: [action.sessionId, ...state.order],
        activeId: action.activate ? action.sessionId : (state.activeId ?? action.sessionId),
        // A late session_created (e.g. in-flight search hits from
        // before a transport death) must not resurrect a connection
        // the transport error just closed; the reconnect handshake
        // (sessions_listed) is what reopens it.
        connection: state.connection === "closed" ? state.connection : "open",
      };
    }

    case "resume_failed": {
      if (state.activeId !== action.sessionId) return state;
      // The reset wipes the just-emitted error node for the failed
      // session — re-home the reason onto the fallback view so the
      // user can see WHY they were bounced back, not just that.
      const reason = action.reason?.trim();
      return {
        ...state,
        ...sessionViewReset(),
        resuming: true,
        activeId: action.previousId,
        nodes: reason
          ? [
              {
                kind: "error",
                key: nextKey("error"),
                message: `恢复会话失败：${reason}`,
                advice: "已回到上一个会话；该会话文件可能已损坏或被移动。",
                retryable: true,
                at: action.at ?? Date.now(),
              },
            ]
          : [],
      };
    }

    case "session_title_changed": {
      // AI-generated title after the first exchange: rename in place, and
      // drop any search snippet so the row goes back to a clean title line.
      const existing = state.sessions[action.sessionId];
      if (!existing || !action.title.trim()) return state;
      return {
        ...state,
        sessions: {
          ...state.sessions,
          [action.sessionId]: { ...existing, title: action.title, snippet: undefined },
        },
      };
    }

    case "status_change": {
      const next = patchSession(state, action.sessionId, {
        status: action.status,
        updatedAt: action.at,
      });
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
          nodes: pushNode(settleEndedBlocks(nodes, { assistant: false }), {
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
          const sep = last.text.endsWith("\n") || !last.text || !action.delta ? "" : "\n\n";
          const extra = (action.attachments ?? []).map((a) => {
            const cwd0 = state.sessions[action.sessionId]?.cwd ?? "";
            if (
              a.dataUrl ||
              !cwd0 ||
              /^[a-zA-Z]:[\\/]/.test(a.path) ||
              a.path.startsWith("/")
            ) {
              return a;
            }
            return { ...a, path: `${cwd0.replace(/[\\/]+$/, "")}/${a.path}` };
          });
          return {
            ...state,
            nodes: [
              ...nodes.slice(0, -1),
              {
                ...last,
                text: last.text + sep + action.delta,
                attachments: extra.length
                  ? [...last.attachments, ...extra]
                  : last.attachments,
              },
            ],
          };
        }
        // Resolve workspace-relative attachment paths against the
        // session cwd so thumbs/reveal keep working after restart.
        const sessionCwd = state.sessions[action.sessionId]?.cwd ?? "";
        const resolved = (action.attachments ?? []).map((a) => {
          if (a.dataUrl || !sessionCwd || /^[a-zA-Z]:[\\/]/.test(a.path) || a.path.startsWith("/")) {
            return a;
          }
          return { ...a, path: `${sessionCwd.replace(/[\\/]+$/, "")}/${a.path}` };
        });
        return {
          ...state,
          nodes: pushNode(settleEndedBlocks(nodes, { assistant: true }), {
            kind: "user",
            key: nextKey("user"),
            text: action.delta,
            attachments: resolved,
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
        nodes: pushNode(settleEndedBlocks(nodes, { assistant: true }), {
          kind: "assistant",
          key: nextKey("assistant"),
          messageId: action.messageId,
          text: action.delta,
          streaming: true,
          at: action.at,
        }),
      };
    }

    case "text_final":
    case "reasoning_final": {
      // Self-heal: overwrite the current streaming block with the
      // server's authoritative step-final text. Any delta lost in
      // transit (observed at high stream rates: alternate fragments
      // missing from the live view while the stored log was intact)
      // is repaired here at every step boundary.
      if (!isActive(action.sessionId) || !action.text) return state;
      const kind = action.type === "text_final" ? "assistant" : "reasoning";
      for (let i = state.nodes.length - 1; i >= 0; i--) {
        const n = state.nodes[i]!;
        if (n.kind !== kind) continue;
        if (n.text === action.text) return state;
        // Latest block only. A settled block (reasoning settles when
        // text starts, before the step-final arrives) may still be
        // healed — but only toward the longer authoritative text,
        // never shrink or rewrite downward.
        if (!n.streaming && action.text.length <= n.text.length) return state;
        const nodes = [...state.nodes];
        nodes[i] = { ...n, text: action.text };
        return { ...state, nodes };
      }
      return state;
    }

    case "tool_call_start": {
      if (!isActive(action.sessionId)) return state;
      return {
        ...state,
        nodes: pushNode(settleEndedBlocks(state.nodes, { assistant: true }), {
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
                linesAdded: action.linesAdded,
                linesRemoved: action.linesRemoved,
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
        turnId: action.turnId,
        status: "waiting",
        at: action.at,
      });
      const next = patchSession(state, action.sessionId, { status: "awaiting_approval" });
      return { ...next, nodes: withNode };
    }

    case "sessions_listed": {
      return state.listed ? state : { ...state, listed: true };
    }

    case "approval_resolved": {
      let matched = false;
      const nodes = state.nodes.map((n) => {
        if (n.kind === "approval" && n.approvalId === action.approvalId) {
          matched = true;
          return { ...n, status: "resolved" as const, decision: action.decision };
        }
        return n;
      });
      const session = state.sessions[action.sessionId];
      if (!matched && session?.status !== "awaiting_approval") return state;
      // Decision-aware status: accept continues the turn (running);
      // decline/timeout also continues it (the model receives the
      // refusal). awaiting_approval ITSELF proves a turn is in
      // flight — do not gate on runStartedAt: after a session switch
      // round-trip the clock is gone (select_session only anchors it
      // for "running" targets), which used to strand a live turn in
      // "idle" on approval. Cancel aborts the run → idle + clock off.
      let next = state;
      if (session && session.status === "awaiting_approval") {
        next = patchSession(state, action.sessionId, {
          status: action.decision === "cancel" ? "idle" : "running",
        });
        if (action.decision === "cancel" && isActive(action.sessionId)) {
          next = { ...next, runStartedAt: null };
        }
      }
      return matched ? { ...next, nodes } : next;
    }

    case "diff_updated": {
      const next = patchSession(state, action.sessionId, { diff: action.files });
      return next;
    }

    case "terminal_created": {
      return {
        ...state,
        // Newest terminal becomes active (panel "＋" lands on the new tab);
        // output alone never steals activation (mirror/bash buffers use a
        // synthetic id that must not become the rendered terminal).
        activeTerminalId: action.terminalId,
        terminalIds: state.terminalIds.includes(action.terminalId)
          ? state.terminalIds
          : [...state.terminalIds, action.terminalId],
      };
    }

    case "terminal_closed": {
      if (!state.terminalIds.includes(action.terminalId)) return state;
      const terminalIds = state.terminalIds.filter((id) => id !== action.terminalId);
      return {
        ...state,
        terminalIds,
        activeTerminalId:
          state.activeTerminalId === action.terminalId
            ? (terminalIds.at(-1) ?? null)
            : state.activeTerminalId,
      };
    }

    case "browser_open_requested": {
      return { ...state, browserOpenSeq: state.browserOpenSeq + 1 };
    }

    case "terminal_activated": {
      if (!state.terminalIds.includes(action.terminalId)) return state;
      return { ...state, activeTerminalId: action.terminalId };
    }

    case "usage": {
      const session = state.sessions[action.sessionId];
      if (!session) return state;
      const withTokens = patchSession(state, action.sessionId, {
        // Cumulative totals (matches persisted summary semantics).
        tokensIn: session.tokensIn + action.inputTokens,
        tokensOut: session.tokensOut + action.outputTokens,
        tokensCached: session.tokensCached + action.cachedTokens,
      });
      if (!isActive(action.sessionId)) return withTokens;
      const prev = state.lastUsage;
      const windowSec = prev
        ? Math.max(0.2, (action.at - prev.at) / 1000)
        : state.runStartedAt
          ? Math.max(1, (action.at - state.runStartedAt) / 1000)
          : 1;
      return {
        ...withTokens,
        lastUsage: {
          input: action.inputTokens,
          output: action.outputTokens,
          cached: action.cachedTokens,
          speed: action.outputTokens / windowSec,
          ...(typeof action.firstTokenMs === "number" ? { ttft: action.firstTokenMs } : {}),
          at: action.at,
        },
      };
    }

    case "files_created": {
      if (!isActive(action.sessionId) || !action.paths.length) return state;
      const last = state.nodes[state.nodes.length - 1];
      if (
        last?.kind === "files" &&
        last.paths.length === action.paths.length &&
        last.paths.every((p, i) => p === action.paths[i])
      ) {
        return state;
      }
      return {
        ...state,
        nodes: pushNode(state.nodes, {
          kind: "files",
          key: nextKey("files"),
          paths: action.paths,
          at: action.at,
        }),
      };
    }

    case "todos_changed": {
      if (!isActive(action.sessionId)) return state;
      return { ...state, todos: action.todos };
    }

    case "history_page": {
      if (!isActive(action.sessionId)) return state;
      return {
        ...state,
        historyTotal: action.total,
        historyHasMore: action.hasMore,
        historyOldest: action.oldestIndex,
        resuming: false,
      };
    }

    case "history_prepend": {
      if (!isActive(action.sessionId)) return state;
      // Fold the older page's events through the same reducer into a
      // scratch transcript, settle its streaming flags, then prepend.
      let tmp: AppState = { ...state, nodes: [] };
      for (const ev of action.events) tmp = reducer(tmp, ev);
      const older = settleEndedBlocks(tmp.nodes, { assistant: true });
      if (!older.length) {
        return {
          ...state,
          historyTotal: action.total,
          historyHasMore: action.hasMore,
          historyOldest: action.oldestIndex,
          resuming: false,
        };
      }
      return {
        ...state,
        nodes: [...older, ...state.nodes],
        historyTotal: action.total,
        historyHasMore: action.hasMore,
        historyOldest: action.oldestIndex,
        resuming: false,
      };
    }

    case "notice": {
      if (!isActive(action.sessionId)) return state;
      return {
        ...state,
        nodes: pushNode(state.nodes, {
          kind: "notice",
          key: nextKey("notice"),
          level: action.level,
          message: action.message,
          at: action.at,
        }),
      };
    }

    case "error": {
      // Transport death reopens the handshake window: listing must
      // complete again before pin persistence may write (and the
      // store re-arms its connection-open signals via listedRef).
      if (action.transport && action.sessionId === "") {
        return state.listed ? { ...state, listed: false } : state;
      }
      // Only fatal (server turn-death) errors mark the session
      // failed — and only while a turn is actually in flight
      // (running/awaiting_approval). A late fatal landing on an
      // idle/completed session must not rewrite its history, and
      // adapter-local request failures (send/cancel/archive) are
      // never fatal. The reducer also drops the run clock itself
      // (not just the store settle) so status and clock agree.
      const target = state.sessions[action.sessionId];
      const fatalityApplies =
        action.fatal === true &&
        (target?.status === "running" || target?.status === "awaiting_approval");
      let next = fatalityApplies
        ? patchSession(state, action.sessionId, { status: "failed" })
        : state;
      if (fatalityApplies && isActive(action.sessionId)) {
        next = { ...next, runStartedAt: null };
      }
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
    case "ui/select_session": {
      // Opening a session marks it read (unread dot clears).
      const cleared =
        state.sessions[action.sessionId]?.unread === true
          ? patchSession(state, action.sessionId, { unread: false })
          : state;
      const target = cleared.sessions[action.sessionId];
      return {
        ...cleared,
        ...sessionViewReset(),
        resuming: true,
        activeId: action.sessionId,
        // A still-running target keeps a run clock anchored at ITS
        // OWN updatedAt (least-wrong proxy for its start). Never
        // reuse the previous session's clock — the elapsed display
        // would show another session's runtime. An idle target gets
        // no clock (and must not inherit the previous todos either).
        runStartedAt:
          target?.status === "running" || target?.status === "awaiting_approval"
            ? target.updatedAt
            : null,
      };
    }

    case "ui/set_connection":
      // Handshake emits this per listed session; returning the same
      // state object lets React bail out instead of re-rendering the
      // shell 150+ times during startup listing.
      return state.connection === action.connection
        ? state
        : { ...state, connection: action.connection };

    case "ui/set_theme":
      return { ...state, theme: action.theme };

    case "ui/set_density":
      return { ...state, density: action.density };

    case "ui/set_prose_size":
      return { ...state, proseSize: action.proseSize };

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
        providerBaseURLOwner: action.providerId,
      };

    case "ui/set_sandbox":
      return { ...state, sandboxMode: action.sandboxMode };

    case "ui/set_browser_auto_open":
      return { ...state, browserAutoOpen: action.autoOpen };

    case "ui/set_screenshot_hotkey":
      return { ...state, screenshotHotkey: action.enabled };

    case "ui/set_close_to_tray":
      return { ...state, closeToTray: action.enabled };

    case "ui/request_terminal_open":
      return { ...state, terminalOpenSeq: state.terminalOpenSeq + 1 };

    case "ui/set_reasoning":
      return { ...state, reasoningId: action.reasoningId };

    case "ui/set_mode":
      return {
        ...state,
        modeId: action.modeId === "expert" ? "expert" : "minimal",
      };

    case "ui/set_default_model": {
      const modelId = action.modelId.trim();
      if (!action.providerId || !modelId) return state;
      return { ...state, defaultProviderId: action.providerId, defaultModelId: modelId };
    }

    case "ui/toggle_sidebar":
      return { ...state, sidebarCollapsed: !state.sidebarCollapsed };

    case "ui/pin_session":
      return patchSession(state, action.sessionId, { pinned: action.pinned });

    case "ui/rename_session": {
      const title = action.title.trim();
      if (!title) return state;
      return patchSession(state, action.sessionId, { title, snippet: undefined });
    }

    case "ui/unread_session":
      return patchSession(state, action.sessionId, { unread: action.unread });

    case "ui/archive_session": {
      const current = state.sessions[action.sessionId];
      if (!current) return state;
      return patchSession(state, action.sessionId, {
        archived: action.archived,
        status: action.archived ? "archived" : current.status === "archived" ? "idle" : current.status,
      });
    }

    case "ui/add_annotation": {
      const text = action.text.trim();
      if (!text) return state;
      const existing = state.annotations[action.path] ?? [];
      const note = action.line ? { text, line: action.line } : { text };
      return {
        ...state,
        annotations: { ...state.annotations, [action.path]: [...existing, note] },
      };
    }

    case "ui/remove_annotation": {
      const existing = state.annotations[action.path] ?? [];
      const next = existing.filter((_, i) => i !== action.index);
      const annotations = { ...state.annotations };
      if (next.length) annotations[action.path] = next;
      else delete annotations[action.path];
      return { ...state, annotations };
    }

    case "ui/clear_annotations":
      return { ...state, annotations: {} };

    case "ui/optimistic_user": {
      // Resolve relative attachment paths against the active session
      // cwd so a just-sent image thumb loads before any replay.
      const cwd =
        (state.activeId ? state.sessions[state.activeId]?.cwd : undefined) ?? "";
      const resolved = action.attachments.map((a) => {
        if (
          a.dataUrl ||
          !cwd ||
          /^[a-zA-Z]:[\\/]/.test(a.path) ||
          a.path.startsWith("/")
        ) {
          return a;
        }
        return { ...a, path: `${cwd.replace(/[\\/]+$/, "")}/${a.path}` };
      });
      return {
        ...state,
        nodes: [
          ...state.nodes,
          {
            kind: "user",
            key: nextKey("user"),
            text: action.text,
            attachments: resolved,
            at: Date.now(),
          },
        ],
        runStartedAt: Date.now(),
      };
    }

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
      return state.errorBanner === action.message
        ? state
        : { ...state, errorBanner: action.message };

    case "ui/settle_streaming":
      return { ...state, nodes: settleStreaming(state.nodes), runStartedAt: null };

    case "ui/search_hit": {
      const existing = state.sessions[action.sessionId];
      if (existing) {
        if (existing.snippet === action.snippet && existing.title === action.title) {
          return state;
        }
        return {
          ...state,
          sessions: {
            ...state.sessions,
            [action.sessionId]: {
              ...existing,
              title: action.title,
              snippet: action.snippet,
              updatedAt: Math.max(existing.updatedAt, action.at),
            },
          },
        };
      }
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
            snippet: action.snippet,
            archived: false,
            empty: false,
            status: "idle",
            pinned: false,
            createdAt: action.at,
            updatedAt: action.at,
            diff: [],
            tokensIn: 0,
            tokensOut: 0,
            tokensCached: 0,
          },
        },
        order: [...state.order, action.sessionId],
      };
    }

    case "ui/clear_search_snippets": {
      if (!Object.values(state.sessions).some((s) => s.snippet)) return state;
      const sessions: AppState["sessions"] = {};
      for (const [id, s] of Object.entries(state.sessions)) {
        sessions[id] = s.snippet ? { ...s, snippet: undefined } : s;
      }
      return { ...state, sessions };
    }

    case "ui/clear_nodes":
      // Preserve `resuming`: SessionRow dispatches select_session
      // (resuming=true) immediately followed by clear_nodes; the
      // reset must not cancel the in-flight resume flag or the
      // TopBar/skeleton flash the welcome-empty state mid-switch.
      return { ...state, ...sessionViewReset(), resuming: state.resuming };

    case "ui/reset":
      return {
        ...state,
        ...sessionViewReset(),
        terminalIds: [],
        activeTerminalId: null,
      };

    default:
      return state;
  }
}

/**
 * Freeze streaming flags when a run ends so the caret disappears.
 * A tool still "running" at settle time never reported its outcome
 * (cancelled/interrupted) — mark it aborted, NOT ok: showing ✓ for a
 * write whose result is unknown is exactly the false certainty to
 * avoid. (Normal completion already landed via tool_call_end.)
 */
export function settleStreaming(nodes: ConversationNode[]): ConversationNode[] {
  return nodes.map((n) => {
    if (n.kind === "assistant" || n.kind === "reasoning") {
      return n.streaming ? { ...n, streaming: false } : n;
    }
    if (n.kind === "tool" && n.status === "running") {
      return { ...n, status: "aborted" as const };
    }
    return n;
  });
}

export type { MessageRole, DiffFile };
