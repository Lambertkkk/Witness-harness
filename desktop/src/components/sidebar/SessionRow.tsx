import {
  Archive,
  ArrowUpRight,
  Copy,
  FolderOpen,
  GitFork,
  LoaderCircle,
  Mail,
  MailOpen,
  Monitor,
  Pencil,
  Pin,
  PinOff,
  MoreHorizontal,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { copyText } from "../../lib/clipboard";
import { cn } from "../../lib/cn";
import { formatElapsed, formatRelative } from "../../lib/format";
import { useHarnessActions } from "../../state/store";
import type { SessionSummary } from "../../types/harness";
import { StatusDot } from "../StatusDot";
import { IconButton } from "../../ui/primitives/IconButton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../ui/context-menu";

/** Global shortcut (App) asks a specific row to start inline rename. */
export const RENAME_SESSION_EVENT = "witness:rename-session";

function highlightedSnippet(text: string, query?: string): React.ReactNode {
  if (!query) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="font-medium text-[var(--color-primary)]">
        {text.slice(idx, idx + query.length)}
      </span>
      {text.slice(idx + query.length)}
    </>
  );
}

type MenuItemProps = {
  onSelect?: () => void;
  disabled?: boolean;
  children?: React.ReactNode;
};

/** Right-aligned shortcut hint, DSH-menu style. */
function Hint({ children }: { children: React.ReactNode }) {
  return (
    <span className="ml-auto pl-8 text-[var(--color-muted)]">{children}</span>
  );
}

// Memoized by props (session identity is preserved for untouched
// rows by the reducer): with 150+ listed sessions, an unmemoized row
// subtree re-rendered on every store change made startup and
// streaming visibly jank. `active`/`runStartedAt` arrive as props
// from the sidebar, which already subscribes to session state.
export const SessionRow = React.memo(function SessionRow({
  session,
  highlightQuery,
  active,
  runStartedAt,
  nowMs,
}: {
  session: SessionSummary;
  highlightQuery?: string;
  active: boolean;
  runStartedAt: number | null;
  nowMs: number;
}) {
  const { dispatch, adapter } = useHarnessActions();
  const running = session.status === "running";
  // Tick the elapsed clock locally: stream events alone don't
  // re-render this row during long tool calls, so a bare
  // formatElapsed(Date.now()) froze at its first value.
  const showElapsed = running && active && runStartedAt !== null;
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    if (!showElapsed) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [showElapsed]);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);

  const selectSessionById = (sessionId: string) => {
    // Clicking the already-active row must be a no-op: clearing +
    // resumeSession(sameId) early-returns in the adapter, which used
    // to leave a permanently blank timeline.
    if (active && sessionId === session.sessionId) return;
    dispatch({ type: "ui/select_session", sessionId });
    if (adapter.kind === "real") {
      // Clear the previous session's timeline, then resume server-side;
      // the server replays this session's derived history as updates.
      dispatch({ type: "ui/clear_nodes" });
      adapter.resumeSession?.(sessionId);
    }
  };
  const select = () => selectSessionById(session.sessionId);

  const togglePin = () =>
    dispatch({
      type: "ui/pin_session",
      sessionId: session.sessionId,
      pinned: !session.pinned,
    });

  const toggleArchive = () => {
    const next = !session.archived;
    dispatch({ type: "ui/archive_session", sessionId: session.sessionId, archived: next });
    adapter.archiveSession?.(session.sessionId, next);
  };

  const toggleUnread = () =>
    dispatch({
      type: "ui/unread_session",
      sessionId: session.sessionId,
      unread: !session.unread,
    });

  const startRename = () => {
    setDraft(session.title || "");
    setEditing(true);
  };

  React.useEffect(() => {
    const onRename = (e: Event) => {
      if ((e as CustomEvent<string>).detail === session.sessionId) startRename();
    };
    window.addEventListener(RENAME_SESSION_EVENT, onRename);
    return () => window.removeEventListener(RENAME_SESSION_EVENT, onRename);
    // startRename reads the latest title via closure over session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.sessionId, session.title]);

  React.useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commitRename = (cancel = false) => {
    setEditing(false);
    if (cancel) return;
    const title = draft.trim();
    if (title && title !== session.title) {
      dispatch({ type: "ui/rename_session", sessionId: session.sessionId, title });
      adapter.renameSession?.(session.sessionId, title);
    }
  };

  const copySessionId = async () => {
    if (await copyText(session.sessionId)) {
      toast.success("已复制 Session ID");
    } else {
      toast.error("复制失败");
    }
  };

  const forkSession = async () => {
    const newId = await adapter.forkSession?.(session.sessionId);
    if (!newId) {
      toast.error("分叉失败");
      return;
    }
    toast.success("已分叉为新会话");
    selectSessionById(newId);
  };

  const revealFile = () => {
    if (!session.file) {
      toast.error("该会话没有可用的文件路径");
      return;
    }
    void window.witness?.revealPath?.(session.file);
  };

  // One menu definition serving both the right-click context menu and
  // the hover "…" dropdown (same actions, DSH-style including hints).
  const renderMenuItems = (kind: "dropdown" | "ctx") => {
    const Item = (
      kind === "ctx" ? ContextMenuItem : DropdownMenuItem
    ) as React.ComponentType<MenuItemProps>;
    const Sub = kind === "ctx" ? ContextMenuSub : DropdownMenuSub;
    const SubTrigger = (
      kind === "ctx" ? ContextMenuSubTrigger : DropdownMenuSubTrigger
    ) as React.ComponentType<MenuItemProps>;
    const SubContent = (
      kind === "ctx" ? ContextMenuSubContent : DropdownMenuSubContent
    ) as React.ComponentType<{ children?: React.ReactNode }>;
    const Sep = kind === "ctx" ? ContextMenuSeparator : DropdownMenuSeparator;
    return (
      <>
        <Item onSelect={togglePin}>
          {session.pinned ? <PinOff size={13} /> : <Pin size={13} />}
          {session.pinned ? "取消置顶" : "置顶"}
        </Item>
        <Item onSelect={startRename}>
          <Pencil size={13} />
          重命名
          <Hint>Ctrl + Alt + G</Hint>
        </Item>
        <Item onSelect={toggleUnread}>
          {session.unread ? <MailOpen size={13} /> : <Mail size={13} />}
          {session.unread ? "标为已读" : "标为未读"}
          <Hint>Ctrl + Shift + U</Hint>
        </Item>
        <Item onSelect={() => void forkSession()}>
          <GitFork size={13} />
          分叉会话
          <Hint>Ctrl + Alt + F</Hint>
        </Item>
        <Sep />
        <Item onSelect={() => void copySessionId()}>
          <Copy size={13} />
          复制 Session ID
        </Item>
        <Sub>
          <SubTrigger>
            <ArrowUpRight size={13} />
            在应用中打开
          </SubTrigger>
          <SubContent>
            <Item onSelect={select}>
              <Monitor size={13} />
              当前窗口打开
            </Item>
            <Item onSelect={revealFile} disabled={!session.file}>
              <FolderOpen size={13} />
              在文件管理器中定位
            </Item>
          </SubContent>
        </Sub>
        <Sep />
        <Item onSelect={toggleArchive}>
          <Archive size={13} />
          {session.archived ? "取消归档会话" : "归档会话"}
          <Hint>Ctrl + Shift + A</Hint>
        </Item>
      </>
    );
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          onClick={select}
          onKeyDown={(e) => {
            if (editing) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              select();
            }
          }}
          data-active={active || undefined}
          data-session-row
          className={cn(
            "session-row group/row relative flex cursor-pointer items-center gap-2",
            "rounded-[var(--sidebar-item-radius)]",
            "pl-[var(--sidebar-item-pad-x)] pr-1",
            "transition-colors duration-[var(--dur-fast)]",
            active
              ? "bg-[var(--color-hover)] text-[var(--color-primary)]"
              : "text-[var(--color-primary)] hover:bg-[var(--color-hover)]",
          )}
          style={
            session.snippet
              ? { minHeight: "var(--sidebar-item-height)" }
              : { height: "var(--sidebar-item-height)" }
          }
        >
          {/* 2px accent indicator on the selected row, not a full grey block. */}
          {active && (
            <span
              className="absolute inset-y-1 left-0 w-[var(--indicator)] rounded-full bg-[var(--color-accent)]"
              aria-hidden
            />
          )}
          <StatusDot status={session.status} />

          <span className="flex min-w-0 flex-1 flex-col justify-center">
            {editing ? (
              <input
                ref={inputRef}
                value={draft}
                aria-label="会话名称"
                onChange={(e) => setDraft(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") commitRename(false);
                  else if (e.key === "Escape") commitRename(true);
                }}
                onBlur={(e) => {
                  // Focus returning to the row's own menu trigger
                  // (Radix restores focus after the rename menu
                  // closes) must not instantly commit/close the editor.
                  if (
                    e.relatedTarget instanceof Node &&
                    e.currentTarget.closest("[data-session-row]")?.contains(e.relatedTarget)
                  ) {
                    return;
                  }
                  commitRename(false);
                }}
                className="h-6 w-full min-w-0 rounded-[var(--radius-chip)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] px-1.5 text-[length:var(--font-size-body)] text-[var(--color-primary)] outline-none focus:border-[var(--color-accent)]"
              />
            ) : (
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className={cn(
                    "truncate text-[length:var(--font-size-body)]",
                    session.unread && !active && "font-semibold",
                  )}
                >
                  {session.pinned && (
                    <Pin
                      size={11}
                      className="mr-1 inline-block -translate-y-px text-[var(--color-muted)]"
                      aria-label="已置顶"
                    />
                  )}
                  {session.title || session.sessionId}
                </span>
                {session.unread && !active && (
                  <span
                    aria-hidden
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]"
                  />
                )}
              </span>
            )}
            {session.snippet && highlightQuery && !editing && (
              <span className="truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                {highlightedSnippet(session.snippet, highlightQuery)}
              </span>
            )}
          </span>

          {/* Running state is explicit and green (one status dot +
              spinner + elapsed), never a bare clock-like number:
              active sessions tick every second, background running
              sessions show 运行中. */}
          {showElapsed && runStartedAt ? (
            <span className="flex shrink-0 items-center gap-1 tabular-nums text-[length:var(--font-size-caption)] text-[var(--dot-running)] transition-opacity duration-[var(--dur-fast)] group-hover/row:opacity-0 group-focus-within/row:opacity-0">
              <LoaderCircle size={11} strokeWidth={1.5} aria-hidden className="animate-spin" />
              {formatElapsed(runStartedAt, now)}
            </span>
          ) : running ? (
            <span className="flex shrink-0 items-center gap-1 text-[length:var(--font-size-caption)] text-[var(--dot-running)] transition-opacity duration-[var(--dur-fast)] group-hover/row:opacity-0 group-focus-within/row:opacity-0">
              <LoaderCircle size={11} strokeWidth={1.5} aria-hidden className="animate-spin" />
              运行中
            </span>
          ) : (
            <span className="shrink-0 tabular-nums text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-opacity duration-[var(--dur-fast)] group-hover/row:opacity-0 group-focus-within/row:opacity-0">
              {formatRelative(session.updatedAt, nowMs)}
            </span>
          )}

          {/* Row actions are hover-only OVERLAYS, not in-flow buttons:
              reserving their width permanently pushed the time meta
              mid-row and left a dead gap at the right edge. */}
          {!editing && (
            <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover/row:opacity-100 focus-within:opacity-100">
              <IconButton
                label={session.pinned ? "取消置顶" : "置顶会话"}
                icon={session.pinned ? PinOff : Pin}
                iconSize="sm"
                active={session.pinned}
                aria-pressed={session.pinned}
                onClick={(e) => {
                  e.stopPropagation();
                  togglePin();
                }}
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    label="会话操作"
                    icon={MoreHorizontal}
                    iconSize="sm"
                    onClick={(e) => e.stopPropagation()}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                  {renderMenuItems("dropdown")}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>{renderMenuItems("ctx")}</ContextMenuContent>
    </ContextMenu>
  );
});
