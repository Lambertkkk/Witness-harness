import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { HarnessProvider, useHarness } from "./state/store";
import { TooltipProvider } from "./components/ui/tooltip";
import { Sidebar } from "./components/sidebar/Sidebar";
import { TopBar } from "./components/topbar/TopBar";
import { Conversation } from "./components/conversation/Conversation";
import { Composer } from "./components/composer/Composer";
import { WorkPanel, type PanelId } from "./components/workpanel/WorkPanel";
import { Column, ColumnBody, Gutter } from "./components/layout/Column";
import { Toaster } from "sonner";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { useShortcuts } from "./hooks/useKeyboard";
import { cn } from "./lib/cn";
import { OPEN_SETTINGS_EVENT } from "./lib/modelConfig";
import { OPEN_PREVIEW_EVENT } from "./lib/previewBridge";
import { LogoOptions } from "./components/LogoOptions";

/** Dev baseline + settings load on demand, keeping them out of the main chunk. */
const UiGallery = lazy(() =>
  import("./ui/gallery/UiGallery").then((m) => ({ default: m.UiGallery })),
);
const SettingsDialog = lazy(() =>
  import("./components/settings/SettingsDialog").then((m) => ({
    default: m.SettingsDialog,
  })),
);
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
  // The right dock is on-demand (like MiniMax/Codex): the conversation
  // owns the full canvas width until the user opens Changes/Files/
  // Terminal/Preview. A permanently docked 400px column crushes the
  // transcript at any window width below ~1500px.
  const [dockOpen, setDockOpen] = useState(false);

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

  // Windows caption-button overlay follows theme + dock state so the
  // top-right block never shows a mismatched seam.
  useEffect(() => {
    window.witness?.setTitleBarTheme?.(state.theme === "light", dockOpen);
  }, [state.theme, dockOpen]);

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

  const newSession = () => {
    // Ask the adapter for a fresh session (session/new RPC). Merely
    // re-setting state cleared the UI into "connecting" forever with
    // nothing coming back — the old bug.
    dispatch({ type: "ui/reset" });
    adapter.newSession?.();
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
        run: () => {
          setPanel("terminal");
          setDockOpen(true);
        },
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
        label: state.theme === "dark" ? "切换到浅色" : "切换到深色",
        group: "视图",
        run: () =>
          dispatch({ type: "ui/set_theme", theme: state.theme === "dark" ? "light" : "dark" }),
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
      [paletteOpen, settingsOpen, dispatch],
    ),
  );

  return (
    // One fixed-height, full-bleed grid: three columns and two 1px gutters.
    // Each column owns its surface; heads/feet align across all three so the
    // horizontal dividers read as continuous grid lines.
    <div className="flex h-full flex-col overflow-hidden bg-[var(--color-base)] text-[var(--color-primary)]">
      <div className="flex min-h-0 flex-1 items-stretch">
        {!collapsed && (
          <>
            <Column surface="sidebar" width={`${sidebarWidth}px`}>
              <Sidebar
                onOpenSettings={() => setSettingsOpen(true)}
                onNewSession={newSession}
                onOpenPalette={() => setPaletteOpen(true)}
                onOpenPanel={(id) => {
                  setPanel(id);
                  setDockOpen(true);
                }}
                activePanel={dockOpen ? panel : undefined}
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
            onOpenPalette={() => setPaletteOpen(true)}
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
                onOpenPanel={(id) => {
                  setPanel(id);
                  setDockOpen(true);
                }}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            )}
          </ColumnBody>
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
            <Column surface="dock" width={`${dockWidth}px`}>
              <WorkPanel
                active={panel}
                onChange={setPanel}
                previewPath={previewPath}
                onPreviewPathChange={setPreviewPath}
              />
            </Column>
          </>
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        actions={actions}
      />
      <Suspense fallback={null}>
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      </Suspense>

      <Toaster
        theme={state.theme}
        position="bottom-right"
        toastOptions={{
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

