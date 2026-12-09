import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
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
import { StatusBar } from "./components/StatusBar";
import { useShortcuts } from "./hooks/useKeyboard";
import { cn } from "./lib/cn";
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
  const { state, dispatch, adapter, mock, setAdapterKind } = useHarness();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panel, setPanel] = useState<PanelId>("changes");
  const [dockWidth, setDockWidth] = useState(400);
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
    // Real adapter handshakes a fresh session; mock replays the script.
    setAdapterKind(state.adapter);
    dispatch({ type: "ui/reset" });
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
        id: "adapter",
        label: state.adapter === "mock" ? "切换到实时数据" : "切换到演示数据",
        group: "数据",
        run: () => setAdapterKind(state.adapter === "mock" ? "real" : "mock"),
      },
      {
        id: "mock-failure",
        label: "演示：失败并重试",
        group: "数据",
        hint: "mock",
        run: () => mock?.showFailure(),
      },
      {
        id: "settings",
        label: "打开设置",
        group: "视图",
        run: () => setSettingsOpen(true),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.adapter, state.theme, state.density, collapsed, mock, dockOpen],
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
            <Column surface="sidebar" width="var(--sidebar-width)">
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
            <Gutter />
          </>
        )}

        <Column surface="canvas">
          <TopBar
            onOpenPalette={() => setPaletteOpen(true)}
            dockOpen={dockOpen}
            onToggleDock={() => setDockOpen((o) => !o)}
          />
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
          <StatusBar />
        </Column>

        {/* The dock is a work surface, not a fixture: on the empty
            (welcome) state it only steals width from the one thing the
            user came to do. It arrives with the first message. */}
        {state.nodes.length > 0 && dockOpen && (
          <>
            <Gutter
              onResize={(dx) => setDockWidth((w) => Math.min(760, Math.max(280, w - dx)))}
            />
            <Column surface="dock" width={`${dockWidth}px`}>
              <WorkPanel active={panel} onChange={setPanel} />
            </Column>
          </>
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        actions={actions}
      />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />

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

