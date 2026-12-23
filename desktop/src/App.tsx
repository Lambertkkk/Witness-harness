import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { HarnessProvider, useHarness } from "./state/store";
import { TooltipProvider } from "./components/ui/tooltip";
import { Sidebar } from "./components/sidebar/Sidebar";
import { RENAME_SESSION_EVENT } from "./components/sidebar/SessionRow";
import { TopBar } from "./components/topbar/TopBar";
import { Conversation } from "./components/conversation/Conversation";
import { Composer } from "./components/composer/Composer";
import { WorkPanel, type PanelId } from "./components/workpanel/WorkPanel";
import { TerminalPanel, type TerminalPlacement } from "./components/workpanel/TerminalPanel";
import { Column, ColumnBody, Gutter } from "./components/layout/Column";
import { Toaster } from "sonner";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { useShortcuts } from "./hooks/useKeyboard";
import { cn } from "./lib/cn";
import { OPEN_SETTINGS_EVENT } from "./lib/modelConfig";
import { OPEN_PREVIEW_EVENT } from "./lib/previewBridge";
import { LogoOptions } from "./components/LogoOptions";

/** Dev baseline loads on demand, keeping it out of the main chunk.
 *  SettingsPage is imported statically: lazy-loading it made the
 *  FIRST open pay chunk fetch+parse (visible hitch) — it's small and
 *  now stays mounted after first open besides. */
const UiGallery = lazy(() =>
  import("./ui/gallery/UiGallery").then((m) => ({ default: m.UiGallery })),
);
import { SettingsPage } from "./components/settings/SettingsPage";
import "./styles/globals.css";

/**
 * `/__ui` is the development visual baseline — an independent route with no
 * entry point in the product navigation (v4 §4). It renders instead of the
 * app so a design decision can be checked against the system before it
 * reaches a feature.
 */
const isUiKitRoute =
  typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/__ui";

/** Logo-selection review page, like /__ui: a design baseline with no entry point in product navigation. */
const isLogoRoute =
  typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/__logo";

export default function App() {
  if (isLogoRoute) {
    return <LogoOptions />;
  }

  // The kit page needs the provider too: L1/L2 components such as `Tip` rely
  // on it, and a design-system page that crashes on hover is not a baseline.
  if (isUiKitRoute) {
    return (
      <TooltipProvider delayDuration={400}>
        <Suspense fallback={null}>
          <UiGallery />
        </Suspense>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider delayDuration={400}>
      <HarnessProvider>
        <Shell />
      </HarnessProvider>
    </TooltipProvider>
  );
}

function Shell() {
  const { state, dispatch, adapter } = useHarness();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panel, setPanel] = useState<PanelId>("overview");
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("witness:sidebar-width"));
      return v >= 200 && v <= 420 ? v : 260;
    } catch {
      return 260;
    }
  });
  const [dockWidth, setDockWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("witness:dock-width:v2"));
      return v >= 280 && v <= 760 ? v : 440;
    } catch {
      return 440;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("witness:sidebar-width", String(sidebarWidth));
    } catch {}
  }, [sidebarWidth]);
  useEffect(() => {
    try {
      localStorage.setItem("witness:dock-width:v2", String(dockWidth));
    } catch {}
  }, [dockWidth]);
  // Terminal placement: right dock (vertical, default) or bottom bar
  // (horizontal). Persisted; the panel itself is portaled between the
  // two slots so its PTY sessions survive the switch.
  const [terminalPlacement, setTerminalPlacement] = useState<TerminalPlacement>(() => {
    try {
      return localStorage.getItem("witness:terminal-placement") === "bottom"
        ? "bottom"
        : "dock";
    } catch {
      return "dock";
    }
  });
  const [bottomTerminalOpen, setBottomTerminalOpen] = useState(false);
  const [bottomTerminalHeight, setBottomTerminalHeight] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("witness:terminal-height"));
      return v >= 140 && v <= 480 ? v : 220;
    } catch {
      return 220;
    }
  });
  const [dockTerminalSlot, setDockTerminalSlot] = useState<HTMLDivElement | null>(null);
  const [bottomTerminalSlot, setBottomTerminalSlot] = useState<HTMLDivElement | null>(null);
  // Stable callback refs: inline arrows re-fire on every render
  // (null + element), each causing a setState render round-trip —
  // during streaming that added a full extra render per token batch.
  const dockTerminalSlotRef = useCallback((el: HTMLDivElement | null) => {
    setDockTerminalSlot((prev) => (prev === el ? prev : el));
  }, []);
  const bottomTerminalSlotRef = useCallback((el: HTMLDivElement | null) => {
    setBottomTerminalSlot((prev) => (prev === el ? prev : el));
  }, []);
  // TerminalPanel must stay MOUNTED once opened (xterm dispose on
  // unmount loses scrollback/fit state). When neither slot is live
  // (dock closed / bottom bar collapsed) it parks in a hidden host
  // instead of unmounting — the WorkPanel slot already does this
  // within the dock; this covers the dock-closed case.
  const [terminalEverOpened, setTerminalEverOpened] = useState(false);
  const [terminalParkSlot, setTerminalParkSlot] = useState<HTMLDivElement | null>(null);
  const terminalParkSlotRef = useCallback((el: HTMLDivElement | null) => {
    setTerminalParkSlot((prev) => (prev === el ? prev : el));
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("witness:terminal-placement", terminalPlacement);
      localStorage.setItem("witness:terminal-height", String(bottomTerminalHeight));
    } catch {}
  }, [terminalPlacement, bottomTerminalHeight]);

  // Settings page mounts on first open, then stays mounted (hidden)
  // like the main shell: remounting it on every open re-paid the
  // mount cost each time.
  const [settingsEverOpened, setSettingsEverOpened] = useState(false);
  useEffect(() => {
    if (settingsOpen) setSettingsEverOpened(true);
  }, [settingsOpen]);

  const placeTerminal = (where: TerminalPlacement) => {
    setTerminalPlacement(where);
    if (where === "bottom") {
      setBottomTerminalOpen(true);
      if (panel === "terminal") setPanel("overview");
    } else {
      setBottomTerminalOpen(false);
      setPanel("terminal");
      setDockOpen(true);
    }
  };
  const openTerminal = () => {
    if (terminalPlacement === "bottom") setBottomTerminalOpen(true);
    else {
      setPanel("terminal");
      setDockOpen(true);
    }
  };
  // Sidebar entries toggle: clicking the already-open panel closes
  // the dock (same for the bottom terminal placement).
  const handleOpenPanel = (id: PanelId) => {
    if (id === "terminal") {
      if (terminalPlacement === "bottom") {
        setBottomTerminalOpen((o) => !o);
      } else if (dockOpen && panel === "terminal") {
        setDockOpen(false);
      } else {
        openTerminal();
      }
      return;
    }
    if (dockOpen && panel === id) {
      setDockOpen(false);
      return;
    }
    setPanel(id);
    setDockOpen(true);
  };
  const handlePanelChange = (id: PanelId) => {
    if (id === "terminal" && terminalPlacement === "bottom") {
      setBottomTerminalOpen(true);
      return;
    }
    setPanel(id);
  };
  // The right dock is on-demand (like MiniMax/Codex): the conversation
  // owns the full canvas width until the user opens Changes/Files/
  // Terminal/Preview. A permanently docked 400px column crushes the
  // transcript at any window width below ~1500px.
  const [dockOpen, setDockOpen] = useState(false);
  useEffect(() => {
    if (bottomTerminalOpen || (dockOpen && panel === "terminal")) {
      setTerminalEverOpened(true);
    }
  }, [bottomTerminalOpen, dockOpen, panel]);

  const collapsed = state.sidebarCollapsed;

  // Narrow windows: the dock yields instead of crushing the transcript.
  // (Only ever closes; reopening stays an explicit user action.)
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1100) setDockOpen(false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Model picker asks for settings via a window event (it has no router
  // access to this dialog's state).
  useEffect(() => {
    const open = () => setSettingsOpen(true);
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
  }, []);

  // Conversation deliverable cards ask the shell to open a file preview.
  useEffect(() => {
    const open = (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      if (typeof path !== "string" || !path) return;
      setPreviewPath(path);
      setPanel("preview");
      setDockOpen(true);
    };
    window.addEventListener(OPEN_PREVIEW_EVENT, open);
    return () => window.removeEventListener(OPEN_PREVIEW_EVENT, open);
  }, []);

  // Model browser control opens the dock on the browser panel — only
  // when the user opted in (默认后台运行：模型在隐藏视图里浏览/截图，
  // 不弹面板打扰对话)。
  const seenBrowserSeq = useRef(state.browserOpenSeq);
  // Active terminal-drag cleanup so unmount/settings-switch mid-drag
  // cannot leak window pointer listeners calling setState on a dead tree.
  const terminalDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      terminalDragCleanupRef.current?.();
      terminalDragCleanupRef.current = null;
    },
    [],
  );
  useEffect(() => {
    if (state.browserOpenSeq === seenBrowserSeq.current) return;
    seenBrowserSeq.current = state.browserOpenSeq;
    if (!state.browserAutoOpen) return;
    setPanel("browser");
    setDockOpen(true);
  }, [state.browserOpenSeq, state.browserAutoOpen]);

  // Inline terminal card ("在终端运行") asks the shell to surface the
  // terminal wherever it lives — bottom bar or dock tab.
  const seenTerminalOpenSeq = useRef(state.terminalOpenSeq);
  useEffect(() => {
    if (state.terminalOpenSeq === seenTerminalOpenSeq.current) return;
    seenTerminalOpenSeq.current = state.terminalOpenSeq;
    if (terminalPlacement === "bottom") {
      setBottomTerminalOpen(true);
    } else {
      setPanel("terminal");
      setDockOpen(true);
    }
  }, [state.terminalOpenSeq, terminalPlacement]);

  // Region-screenshot hotkey lives in main (primary Ctrl+Alt+Shift+A,
  // avoiding QQ's Ctrl+Alt+A and WeChat's Alt+A collisions);
  // keep its registration in sync with the persisted toggle.
  const screenshotHotkey = state.screenshotHotkey;
  useEffect(() => {
    if (!window.witness?.setScreenshotHotkey) return;
    void window.witness
      .setScreenshotHotkey(screenshotHotkey)
      .then((ok) => {
        if (screenshotHotkey && !ok) {
          toast.error("截图快捷键注册失败（备用组合可能也被其他软件占用）");
        }
      })
      .catch(() => {});
  }, [screenshotHotkey]);

  // Surface transport-level problems as toasts instead of silent state changes.
  const lastError = useRef<string | null>(null);
  useEffect(() => {
    const nodes = state.nodes;
    const last = nodes[nodes.length - 1];
    if (last?.kind === "error" && last.message !== lastError.current) {
      lastError.current = last.message;
      toast.error(last.message, { description: last.advice });
    }
  }, [state.nodes]);

  const newSession = (cwd?: string) => {
    // Ask the adapter for a fresh session (session/new RPC). Merely
    // re-setting state cleared the UI into "connecting" forever with
    // nothing coming back — the old bug.
    // Defensive: a DOM event must never be treated as the workspace
    // path (see Sidebar's onClick wrapper) — its circular React-fiber
    // graph crashes JSON.stringify in the transport.
    const dir = typeof cwd === "string" && cwd.trim() ? cwd : undefined;
    dispatch({ type: "ui/reset" });
    // A fresh conversation starts with a clean workspace: collapse
    // the right dock (and bottom terminal) instead of carrying the
    // previous session's panels over.
    setDockOpen(false);
    setBottomTerminalOpen(false);
    adapter.newSession?.(dir);
  };

  // New workspace: pick a folder (the native dialog also lets the
  // user create one inline on Windows) and start a fresh session
  // inside it — it shows up as its own project group in the sidebar.
  const handleNewWorkspace = async () => {
    if (!window.witness?.pickDirectory) {
      toast.error("仅桌面版可选择文件夹新建运行空间");
      return;
    }
    const dir = await window.witness.pickDirectory().catch(() => null);
    if (!dir) return;
    newSession(dir);
  };

  const actions = useMemo<PaletteAction[]>(
    () => [
      {
        id: "new-session",
        label: "新建会话",
        group: "会话",
        run: newSession,
      },
      {
        id: "new-workspace",
        label: "新建运行空间（选择文件夹）",
        group: "会话",
        run: handleNewWorkspace,
      },
      {
        id: "open-overview",
        label: "打开工作面板总览",
        group: "面板",
        run: () => {
          setPanel("overview");
          setDockOpen(true);
        },
      },
      {
        id: "refresh-diff",
        label: "刷新变更面板",
        group: "面板",
        run: () => {
          adapter.refreshDiff();
          setPanel("changes");
          setDockOpen(true);
        },
      },
      {
        id: "open-terminal",
        label: "打开终端",
        group: "面板",
        run: () => openTerminal(),
      },
      {
        id: "terminal-to-bottom",
        label: "终端：移到底部面板",
        group: "面板",
        run: () => placeTerminal("bottom"),
      },
      {
        id: "terminal-to-dock",
        label: "终端：移到右侧面板",
        group: "面板",
        run: () => placeTerminal("dock"),
      },
      {
        id: "toggle-dock",
        label: dockOpen ? "关闭工作面板" : "打开工作面板",
        group: "面板",
        run: () => setDockOpen((o) => !o),
      },
      {
        id: "toggle-sidebar",
        label: collapsed ? "展开侧栏" : "折叠侧栏",
        group: "视图",
        run: () => dispatch({ type: "ui/toggle_sidebar" }),
      },
      {
        id: "toggle-theme",
        label: {
          dark: "切换到浅色",
          light: "切换到纸白",
          paper: "切换到瑞士红",
          swiss: "切换到石墨线",
          graphite: "切换到工业灰",
          industry: "切换到图纸",
          grid: "切换到 Codex",
          codex: "切换到深色",
        }[state.theme],
        group: "视图",
        run: () =>
          dispatch({
            type: "ui/set_theme",
            theme: {
              dark: "light",
              light: "paper",
              paper: "swiss",
              swiss: "graphite",
              graphite: "industry",
              industry: "grid",
              grid: "codex",
              codex: "dark",
            }[state.theme] as typeof state.theme,
          }),
      },
      {
        id: "toggle-density",
        label: state.density === "compact" ? "切到舒适密度" : "切到紧凑密度",
        group: "视图",
        run: () =>
          dispatch({
            type: "ui/set_density",
            density: state.density === "compact" ? "comfortable" : "compact",
          }),
      },
      {
        id: "settings",
        label: "打开设置",
        group: "视图",
        run: () => setSettingsOpen(true),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.theme, state.density, collapsed, dockOpen],
  );

  useShortcuts(
    useMemo(
      () => [
        { key: "k", mod: true, handler: () => setPaletteOpen((o) => !o) },
        {
          key: "\\",
          mod: true,
          handler: () => dispatch({ type: "ui/toggle_sidebar" }),
        },
        {
          key: ",",
          mod: true,
          handler: () => setSettingsOpen(true),
        },
        // Session operations on the ACTIVE session (same set as the
        // sidebar row menu, DSH-style keys). Rename asks the mounted
        // row to open its inline editor.
        {
          key: "g",
          mod: true,
          alt: true,
          handler: () => {
            if (state.activeId) {
              window.dispatchEvent(
                new CustomEvent(RENAME_SESSION_EVENT, { detail: state.activeId }),
              );
            }
          },
        },
        {
          key: "u",
          mod: true,
          shift: true,
          handler: () => {
            const id = state.activeId;
            if (!id) return;
            dispatch({
              type: "ui/unread_session",
              sessionId: id,
              unread: !state.sessions[id]?.unread,
            });
          },
        },
        {
          key: "f",
          mod: true,
          alt: true,
          handler: () => {
            const id = state.activeId;
            if (!id) return;
            void adapter.forkSession?.(id).then((newId) => {
              if (!newId) {
                toast.error("分叉失败");
                return;
              }
              toast.success("已分叉为新会话");
              dispatch({ type: "ui/select_session", sessionId: newId });
              dispatch({ type: "ui/clear_nodes" });
              adapter.resumeSession?.(newId);
            });
          },
        },
        {
          key: "a",
          mod: true,
          shift: true,
          handler: () => {
            const id = state.activeId;
            if (!id) return;
            const next = !state.sessions[id]?.archived;
            dispatch({ type: "ui/archive_session", sessionId: id, archived: next });
            adapter.archiveSession?.(id, next);
          },
        },
        // Esc anywhere dismisses the palette first, then closes overlays.
        {
          key: "Escape",
          allowInInput: true,
          handler: () => {
            if (paletteOpen) setPaletteOpen(false);
            else if (settingsOpen) setSettingsOpen(false);
          },
        },
      ],
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [paletteOpen, settingsOpen, dispatch, state.activeId, state.sessions, adapter],
    ),
  );

  return (
    // One fixed-height, full-bleed grid: three columns and two 1px gutters.
    // Each column owns its surface; heads/feet align across all three so the
    // horizontal dividers read as continuous grid lines.
    <div className="flex h-full flex-col overflow-hidden bg-[var(--color-base)] text-[var(--color-primary)]">
      {settingsEverOpened && (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            !settingsOpen && "hidden",
          )}
        >
          <SettingsPage
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            terminalPlacement={terminalPlacement}
            onTerminalPlacementChange={placeTerminal}
          />
        </div>
      )}
      {/* Main shell stays MOUNTED (display:none) while settings are open:
          unmounting it tore down the conversation DOM, xterm instances
          and the browser panel, which made the first open (and the
          return) hitch. Hidden panels report zero-size rects, which
          the terminal fit guard and browser bounds already handle. */}
      <div className={cn("flex min-h-0 flex-1 flex-col", settingsOpen && "hidden")}>
      <div className="flex min-h-0 flex-1 items-stretch">
        {!collapsed && (
          <>
            <Column surface="sidebar" width={`${sidebarWidth}px`}>
              <Sidebar
                onOpenSettings={() => setSettingsOpen(true)}
                onNewSession={newSession}
                onNewWorkspace={handleNewWorkspace}
                onOpenPalette={() => setPaletteOpen(true)}
                onOpenPanel={handleOpenPanel}
                activePanel={
                  terminalPlacement === "bottom" && bottomTerminalOpen
                    ? "terminal"
                    : dockOpen
                      ? panel
                      : undefined
                }
              />
            </Column>
            <Gutter
              ariaLabel="调整侧栏宽度"
              onResize={(dx) =>
                setSidebarWidth((w) => Math.min(420, Math.max(200, w + dx)))
              }
              onReset={() => setSidebarWidth(260)}
            />
          </>
        )}

        <Column surface="canvas" className="min-w-0">
          <TopBar
            dockOpen={dockOpen}
            onToggleDock={() => setDockOpen((o) => !o)}
          />
          {state.errorBanner && (
            <div
              role="alert"
              className="flex shrink-0 items-center gap-2 border-b border-[var(--color-danger)]/40 bg-[var(--color-elevated)] px-3 py-1.5"
            >
              <AlertTriangle
                size={14}
                strokeWidth={1.5}
                className="shrink-0 text-[var(--color-danger)]"
              />
              <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-meta)] text-[var(--color-primary)]">
                {state.errorBanner}
              </span>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="flex shrink-0 items-center gap-1 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-2 py-0.5 text-[length:var(--font-size-meta)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]"
              >
                <RefreshCw size={12} strokeWidth={1.5} />
                重新连接
              </button>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => dispatch({ type: "ui/set_error_banner", message: null })}
                className="shrink-0 text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
              >
                <X size={14} strokeWidth={1.5} />
              </button>
            </div>
          )}
          <ColumnBody className="flex flex-col">
            <Conversation />
            {/* The welcome screen owns its own full-size composer, so the
                docked one only appears once a conversation has started. */}
            {state.nodes.length > 0 && (
              <Composer
                onOpenPanel={handleOpenPanel}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            )}
          </ColumnBody>

          {/* Bottom terminal bar (horizontal placement): height is
              user-draggable via the top handle, persisted. */}
          {terminalPlacement === "bottom" && bottomTerminalOpen && (
            <div
              className="flex shrink-0 flex-col border-t border-[var(--color-line)] bg-[var(--color-dock)]"
              style={{ height: bottomTerminalHeight }}
            >
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="调整底部终端高度"
                tabIndex={0}
                title="拖拽调整高度，双击复位"
                className="h-1.5 w-full shrink-0 cursor-row-resize transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-line-strong)] focus-visible:bg-[var(--color-line-strong)] focus:outline-none"
                onPointerDown={(e) => {
                  e.preventDefault();
                  terminalDragCleanupRef.current?.();
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    /* capture unavailable — window listeners still work */
                  }
                  const startY = e.clientY;
                  const startH = bottomTerminalHeight;
                  function move(ev: PointerEvent) {
                    // Released outside the window: pointerup may never
                    // arrive; buttons===0 means the drag is over.
                    if (ev.buttons === 0) {
                      up();
                      return;
                    }
                    setBottomTerminalHeight(
                      Math.min(480, Math.max(140, startH + (startY - ev.clientY))),
                    );
                  }
                  function up() {
                    window.removeEventListener("pointermove", move);
                    window.removeEventListener("pointerup", up);
                    window.removeEventListener("pointercancel", up);
                    if (terminalDragCleanupRef.current === up) {
                      terminalDragCleanupRef.current = null;
                    }
                  }
                  terminalDragCleanupRef.current = up;
                  window.addEventListener("pointermove", move);
                  window.addEventListener("pointerup", up);
                  window.addEventListener("pointercancel", up);
                }}
                onDoubleClick={() => setBottomTerminalHeight(220)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setBottomTerminalHeight((h) => Math.min(480, h + 8));
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setBottomTerminalHeight((h) => Math.max(140, h - 8));
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    setBottomTerminalHeight(220);
                  }
                }}
              />
              <div ref={bottomTerminalSlotRef} className="min-h-0 flex-1" />
            </div>
          )}
        </Column>

        {/* The dock is a work surface, not a fixture: it stays closed on
            the welcome state until the user explicitly opens a panel
            (sidebar/tab/slash all set dockOpen) — an explicit click must
            never land on a dead control. */}
        {dockOpen && (
          <>
            <Gutter
              ariaLabel="调整工作面板宽度"
              onResize={(dx) => setDockWidth((w) => Math.min(760, Math.max(280, w - dx)))}
              onReset={() => setDockWidth(440)}
            />
            <Column
              surface="dock"
              // Clamp to min(640px, 42vw): a persisted 760px dock on
              // a 1800px window squeezed the conversation column to
              // ~600px and clipped the composer/send button. The
              // drag state keeps the user's width; only the
              // rendered width is clamped.
              width={`${Math.min(dockWidth, 640, Math.max(320, Math.floor(window.innerWidth * 0.42)))}px`}
            >
              <WorkPanel
                active={panel}
                onChange={handlePanelChange}
                onCloseDock={() => setDockOpen(false)}
                previewPath={previewPath}
                onPreviewPathChange={setPreviewPath}
                overlayOpen={settingsOpen || paletteOpen}
                terminalSlotRef={dockTerminalSlotRef}
              />
            </Column>
          </>
        )}
      </div>

      {/* Terminal lives in exactly one slot at a time (dock or bottom
          bar); portaling between them keeps the panel mounted across
          placement switches. */}
      {(() => {
        const liveSlot =
          terminalPlacement === "bottom"
            ? bottomTerminalOpen
              ? bottomTerminalSlot
              : null
            : dockOpen && panel === "terminal"
              ? dockTerminalSlot
              : null;
        const slot =
          liveSlot ?? (terminalEverOpened ? terminalParkSlot : null);
        if (!slot) return null;
        return createPortal(
          <TerminalPanel
            placement={terminalPlacement}
            onPlacementChange={placeTerminal}
            onCloseBottom={
              terminalPlacement === "bottom" ? () => setBottomTerminalOpen(false) : undefined
            }
          />,
          slot,
        );
      })()}

      {/* Permanent hidden park host for TerminalPanel (see above). */}
      <div ref={terminalParkSlotRef} hidden />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        actions={actions}
      />
      </div>

      <Toaster
        theme={
          state.theme === "dark" || state.theme === "graphite" || state.theme === "codex"
            ? "dark"
            : "light"
        }
        position="bottom-right"
        closeButton
        toastOptions={{
          closeButtonAriaLabel: "关闭通知",
          className:
            "!bg-[var(--color-elevated)] !text-[var(--color-primary)] !border-[var(--color-line-strong)] !rounded-[var(--radius-control)] !text-[length:var(--font-size-meta)]",
        }}
      />
    </div>
  );
}

/** App-level error surface so a thrown render never blanks the window. */
export function ErrorSurface({ error }: { error: Error }) {
  return (
    <div className={cn("h-full overflow-auto p-8")}>
      <h1 className="m-0 mb-3 text-[length:var(--font-size-section)] font-semibold text-[var(--color-danger)]">
        界面渲染失败
      </h1>
      <pre className="whitespace-pre-wrap break-words rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-surface)] p-3 font-code text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
        {error.stack ?? error.message}
      </pre>
    </div>
  );
}

