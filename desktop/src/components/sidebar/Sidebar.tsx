import {
  ChevronDown,
  ChevronRight,
  Command,
  FolderGit2,
  Globe,
  Network,
  PackageOpen,
  PanelLeftClose,
  Plus,
  Puzzle,
  Search,
  Settings,
  Terminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getProfileName, PROFILE_CHANGED_EVENT } from "../../lib/profile";
import { cn } from "../../lib/cn";
import { useHarness } from "../../state/store";
import { basename } from "../../lib/format";
import { modLabel } from "../../hooks/useKeyboard";
import type { SessionSummary } from "../../types/harness";
import { IconButton } from "../../ui/primitives/IconButton";
import { Logo } from "../../ui/primitives/Logo";
import { SidebarSkeleton } from "../ui/skeleton";
import { ColumnBody, ColumnFoot, ColumnHead } from "../layout/Column";
import type { PanelId } from "../workpanel/WorkPanel";
import { SessionRow } from "./SessionRow";

export function Sidebar({
  onOpenSettings,
  onNewSession,
  onNewWorkspace,
  onOpenPalette,
  onOpenPanel,
  activePanel,
}: {
  onOpenSettings: () => void;
  onNewSession: () => void;
  /** Pick a folder and start a fresh session inside it (new project group). */
  onNewWorkspace: () => void;
  onOpenPalette: () => void;
  onOpenPanel: (panel: PanelId) => void;
  /** Currently open dock panel, highlighted in the nav; undefined = dock closed. */
  activePanel?: PanelId;
}) {
  const { state, dispatch, adapter } = useHarness();

  const [profileName, setProfileName] = useState(getProfileName);
  const [osUsername, setOsUsername] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    window.witness
      ?.userInfo()
      .then((u) => {
        if (alive && u?.username) setOsUsername(u.username);
      })
      .catch(() => {});
    const onProfileChange = () => setProfileName(getProfileName());
    window.addEventListener(PROFILE_CHANGED_EVENT, onProfileChange);
    window.addEventListener("storage", onProfileChange);
    return () => {
      alive = false;
      window.removeEventListener(PROFILE_CHANGED_EVENT, onProfileChange);
      window.removeEventListener("storage", onProfileChange);
    };
  }, []);

  const displayName = profileName || osUsername || "本地用户";
  const displayInitial = displayName.trim().charAt(0).toUpperCase() || "本";

  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  // Bound DOM size per project (rows are memoized, but thousands of
  // sessions would still mount thousands of nodes). Overflow gets an
  // explicit expander; the active session is always rendered.
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  // Relative times ("刚刚/几分钟前") must keep advancing for
  // background sessions that otherwise never re-render.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Content search: debounced server-side hits merge into the list as
  // summarized sessions carrying a snippet (reducer dedups by id).
  // Monotonic seq guard: a slow earlier query must never overwrite a
  // newer query's hits (alive flag alone raced across effect runs).
  const searchSeqRef = useRef(0);
  useEffect(() => {
    const q = query.trim();
    const seq = ++searchSeqRef.current;
    if (!q) {
      dispatch({ type: "ui/clear_search_snippets" });
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      adapter
        .searchSessions?.(q)
        .then((hits) => {
          if (!alive || searchSeqRef.current !== seq) return;
          for (const h of hits) {
            dispatch({
              // Side-effect-free merge: session_created would also
              // grab activeId, front-insert order, and flip the
              // connection to "open" from a background search.
              type: "ui/search_hit",
              sessionId: h.sessionId,
              title: h.title,
              project: basename(h.cwd) || "workspace",
              cwd: h.cwd,
              model: h.model,
              snippet: h.snippet,
              at: h.at,
            });
          }
        })
        .catch(() => {});
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, adapter, dispatch]);

  const loading = state.connection === "connecting" && state.order.length === 0;

  const visible = useMemo(() => {
    const all = state.order
      .map((id) => state.sessions[id])
      .filter((s): s is SessionSummary => Boolean(s));

    // Archived and never-conversed sessions are out of the way by default;
    // archived ones reappear while searching (to unarchive from the menu).
    let list = query.trim()
      ? all.filter((s) => !s.empty)
      : all.filter((s) => !s.archived && !s.empty);
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.project.toLowerCase().includes(q) ||
          s.model.toLowerCase().includes(q) ||
          // Full-text hits carry a snippet; the query lives in the body,
          // not the title — without this they were filtered back out.
          (s.snippet?.toLowerCase().includes(q) ?? false),
      );
    }
    // Pinned first, then most recently updated.
    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
  }, [state.order, state.sessions, query]);

  const projects = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const s of visible) {
      const arr = map.get(s.project) ?? [];
      arr.push(s);
      map.set(s.project, arr);
    }
    return [...map.entries()];
  }, [visible]);

  const PROJECT_ROW_CAP = 50;
  const toggleProjectExpanded = (p: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const toggleProject = (p: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  return (
    <>
      {/* head: fixed 44px, transparent, single 1px bottom divider */}
      <ColumnHead className="drag gap-1 px-2">
        <Logo className="ml-1 h-5 w-5 text-[var(--color-primary)]" />
        <span className="px-1.5 text-[length:var(--font-size-body)] font-semibold leading-none text-[var(--color-primary)]">
          Witness
        </span>
        <div className="no-drag ml-auto flex items-center gap-0.5">
          <IconButton
            label="折叠侧栏"
            icon={PanelLeftClose}
            onClick={() => dispatch({ type: "ui/toggle_sidebar" })}
          />
        </div>
      </ColumnHead>

      {/* Always-visible session search (title/project/model + server
          full-text content hits with snippets). */}
      <div className="px-2 pb-1.5 pt-1.5">
        <div className="no-drag relative">
          <Search
            size={13}
            strokeWidth={1.5}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="搜索会话"
            aria-label="搜索会话"
            className="h-7 w-full rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] pl-8 pr-7 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="清除搜索"
              title="清除搜索"
              onClick={() => setQuery("")}
              className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
            >
              <X size={11} strokeWidth={1.5} />
            </button>
          )}
        </div>
      </div>

      {/* body: the only scroll container */}
      <ColumnBody className="px-1.5 pb-2">
        <button
          type="button"
          // NEVER pass onNewSession bare: the click MouseEvent would
          // land in its `cwd` parameter (an HTMLButtonElement-carrying
          // object — JSON.stringify of the RPC params then throws
          // "circular structure" and the whole window dies).
          onClick={() => onNewSession()}
          className="mb-1 flex w-full items-center gap-2 rounded-[var(--sidebar-item-radius)] pl-[var(--sidebar-item-pad-x)] text-left text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
          style={{ height: "var(--sidebar-item-height)" }}
        >
          <Plus size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-primary)]" />
          新建会话
        </button>

        {/* quick-entry nav: every row is a real destination in this shell */}
        <nav aria-label="快捷入口" className="mb-3 flex flex-col gap-px">
          <NavRow icon={Command} label="命令面板" hint={`${modLabel}K`} onClick={onOpenPalette} />
          <NavRow
            icon={Terminal}
            label="终端"
            active={activePanel === "terminal"}
            onClick={() => onOpenPanel("terminal")}
          />
          <NavRow
            icon={Globe}
            label="浏览器"
            active={activePanel === "browser"}
            onClick={() => onOpenPanel("browser")}
          />
          <NavRow
            icon={PackageOpen}
            label="交付物"
            active={activePanel === "deliverables"}
            onClick={() => onOpenPanel("deliverables")}
          />
          <NavRow
            icon={Puzzle}
            label="插件"
            active={activePanel === "plugins"}
            onClick={() => onOpenPanel("plugins")}
          />
          <NavRow
            icon={Network}
            label="MCP"
            active={activePanel === "mcp"}
            onClick={() => onOpenPanel("mcp")}
          />
          <NavRow icon={Settings} label="设置" onClick={onOpenSettings} />
        </nav>

        <div className="mb-1 flex items-center justify-between px-1.5">
          <span className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
            最近任务
          </span>
          <IconButton
            label="新建运行空间"
            title="新建运行空间（选择文件夹，在其中新建会话）"
            icon={Plus}
            iconSize="sm"
            onClick={onNewWorkspace}
          />
        </div>
        {loading ? (
          <SidebarSkeleton />
        ) : projects.length === 0 ? (
          <div className="px-2 py-6 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            {query ? "没有匹配的会话" : "还没有会话"}
          </div>
        ) : (
          projects.map(([project, items]) => {
            const collapsed = collapsedProjects.has(project);
            return (
              <section key={project} className="mb-1">
                <button
                  type="button"
                  onClick={() => toggleProject(project)}
                  className="mt-3 mb-1.5 flex w-full items-center gap-1 px-1.5 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)] transition-colors hover:text-[var(--color-primary)]"
                  aria-expanded={!collapsed}
                >
                  {collapsed ? (
                    <ChevronRight size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                  ) : (
                    <ChevronDown size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                  )}
                  <FolderGit2 size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                  <span className="truncate">{project || "未命名项目"}</span>
                  <span className="ml-auto tabular-nums opacity-60">{items.length}</span>
                </button>
                {!collapsed && (
                  <div className="flex flex-col gap-px">
                    {items
                      .filter(
                        (_s, idx) =>
                          expandedProjects.has(project) ||
                          idx < PROJECT_ROW_CAP ||
                          _s.sessionId === state.activeId,
                      )
                      .map((s) => (
                        <SessionRow
                          key={s.sessionId}
                          session={s}
                          highlightQuery={query.trim() || undefined}
                          active={s.sessionId === state.activeId}
                          runStartedAt={state.runStartedAt}
                          nowMs={now}
                        />
                      ))}
                    {!expandedProjects.has(project) && items.length > PROJECT_ROW_CAP && (
                      <button
                        type="button"
                        onClick={() => toggleProjectExpanded(project)}
                        className="px-2 py-1 text-left text-[length:var(--font-size-meta)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
                      >
                        显示其余 {items.length - PROJECT_ROW_CAP} 个会话
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })
        )}
      </ColumnBody>

      {/* foot: fixed 46px column foot — workspace identity row, sized so
          the avatar + name sit comfortably instead of crammed. */}
      <ColumnFoot className="gap-1 px-2">
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="用户信息"
          title="用户信息"
          className="-ml-1 flex min-w-0 items-center gap-2.5 rounded-[var(--radius-control)] py-1.5 pl-1.5 pr-2 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
        >
          <span
            aria-hidden
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-[var(--color-line)] bg-[var(--color-elevated)] text-[length:var(--font-size-meta)] font-semibold text-[var(--color-primary)]"
          >
            {displayInitial}
          </span>
          {/* Single-line identity row: shares one baseline (and the foot's
              fixed height) with the centre StatusBar next door. */}
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
              {displayName}
            </span>
            <span aria-hidden className="shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              ·
            </span>
            <span className="truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              本地工作区
            </span>
          </span>
        </button>
      </ColumnFoot>
    </>
  );
}

function NavRow({
  icon: Icon,
  label,
  hint,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  hint?: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn(
        "side-nav-row relative flex w-full items-center gap-2.5 rounded-[var(--sidebar-item-radius)] pl-[var(--sidebar-item-pad-x)] pr-2 text-left text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]",
        active && "bg-[var(--color-hover)]",
      )}
      style={{ height: "var(--sidebar-item-height)" }}
    >
      {active && (
        <span
          className="absolute inset-y-1 left-0 w-[var(--indicator)] rounded-full bg-[var(--color-accent)]"
          aria-hidden
        />
      )}
      <Icon size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-primary)]" />
      <span className="truncate">{label}</span>
      {hint && (
        <span className="ml-auto shrink-0 font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          {hint}
        </span>
      )}
    </button>
  );
}


