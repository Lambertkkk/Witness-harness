import { Archive, Pin, PinOff, MoreHorizontal } from "lucide-react";
import * as React from "react";
import { cn } from "../../lib/cn";
import { formatElapsed, formatRelative, formatTokens } from "../../lib/format";
import { useHarness } from "../../state/store";
import type { SessionSummary } from "../../types/harness";
import { StatusDot } from "../StatusDot";
import { IconButton } from "../../ui/primitives/IconButton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../ui/context-menu";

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

export function SessionRow({
  session,
  highlightQuery,
}: {
  session: SessionSummary;
  highlightQuery?: string;
}) {
  const { state, dispatch, adapter } = useHarness();
  const active = state.activeId === session.sessionId;
  const running = session.status === "running";

  const select = () => {
    dispatch({ type: "ui/select_session", sessionId: session.sessionId });
    if (adapter.kind === "real") {
      // Clear the previous session's timeline, then resume server-side;
      // the server replays this session's derived history as updates.
      dispatch({ type: "ui/clear_nodes" });
      adapter.resumeSession?.(session.sessionId);
    }
  };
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

  const menuItems = (
    <>
      <ContextMenuItem onSelect={togglePin}>
        {session.pinned ? <PinOff size={13} /> : <Pin size={13} />}
        {session.pinned ? "取消置顶" : "置顶"}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={toggleArchive}>
        <Archive size={13} />
        {session.archived ? "取消归档" : "归档"}
      </ContextMenuItem>
    </>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          onClick={select}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              select();
            }
          }}
          className={cn(
            "group/row relative flex cursor-pointer items-center gap-2",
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
            <span className="truncate text-[length:var(--font-size-body)]">
              {session.pinned && (
                <Pin
                  size={11}
                  className="mr-1 inline-block -translate-y-px text-[var(--color-muted)]"
                  aria-label="已置顶"
                />
              )}
              {session.title || session.sessionId}
            </span>
            {session.snippet && (
              <span className="truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                {highlightedSnippet(session.snippet, highlightQuery)}
              </span>
            )}
          </span>

          {/* Per-session token total (latest prompt + cumulative output),
              shown when the session actually consumed tokens. */}
          {session.tokensOut > 0 && (
            <span
              className="shrink-0 font-code text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]"
              title={`本会话共 ${formatTokens(session.tokensIn + session.tokensOut)} tokens`}
            >
              {formatTokens(session.tokensIn + session.tokensOut)}
            </span>
          )}

          {/* Model name is only shown on hover so the title keeps its width. */}
          {running && state.runStartedAt && state.activeId === session.sessionId ? (
            <span className="shrink-0 font-code text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-accent)]">
              {formatElapsed(state.runStartedAt, Date.now())}
            </span>
          ) : (
            <span className="shrink-0 text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
              {formatRelative(session.updatedAt, Date.now())}
            </span>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                label="会话操作"
                icon={MoreHorizontal}
                iconSize="sm"
                onClick={(e) => e.stopPropagation()}
                className="opacity-0 group-hover/row:opacity-100 data-[state=open]:opacity-100"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem onSelect={togglePin}>
                {session.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                {session.pinned ? "取消置顶" : "置顶"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={toggleArchive}>
                <Archive size={13} />
                {session.archived ? "取消归档" : "归档"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>{menuItems}</ContextMenuContent>
    </ContextMenu>
  );
}
