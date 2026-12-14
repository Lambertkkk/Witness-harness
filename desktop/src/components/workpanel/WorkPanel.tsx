import {
  Eye,
  FileDiff,
  Globe,
  Folder,
  LayoutGrid,
  ListTodo,
  Network,
  PackageOpen,
  Puzzle,
  Terminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useHarness } from "../../state/store";
import { cn } from "../../lib/cn";
import { ColumnBody, ColumnHead } from "../layout/Column";
import { TabStrip } from "../../ui/composites/TabStrip";
import { BrowserPanel } from "./BrowserPanel";
// TerminalPanel is portaled in by the shell (dock slot or bottom bar).
import { ChangesPanel } from "./ChangesPanel";
import { FilesPanel } from "./FilesPanel";
import { DeliverablesPanel } from "./DeliverablesPanel";
import { McpPanel } from "./McpPanel";
import { OverviewPanel } from "./OverviewPanel";
import { PluginsPanel } from "./PluginsPanel";
import { PreviewPanel } from "./PreviewPanel";
import { CaptionButtons } from "../topbar/CaptionButtons";
import { IconButton } from "../../ui/primitives/IconButton";
import { ProgressPanel } from "./ProgressPanel";

export type PanelId =
  | "overview"
  | "changes"
  | "files"
  | "terminal"
  | "browser"
  | "deliverables"
  | "preview"
  | "progress"
  | "plugins"
  | "mcp";

const TABS: Array<{ id: PanelId; label: string; icon: LucideIcon }> = [
  { id: "overview", label: "总览", icon: LayoutGrid },
  { id: "changes", label: "变更", icon: FileDiff },
  { id: "files", label: "文件", icon: Folder },
  { id: "terminal", label: "终端", icon: Terminal },
  { id: "browser", label: "浏览器", icon: Globe },
  { id: "deliverables", label: "交付物", icon: PackageOpen },
  { id: "preview", label: "预览", icon: Eye },
  { id: "progress", label: "进度", icon: ListTodo },
  { id: "plugins", label: "插件", icon: Puzzle },
  { id: "mcp", label: "MCP", icon: Network },
];

export function WorkPanel({
  active,
  onChange,
  onCloseDock,
  previewPath: controlledPath,
  onPreviewPathChange,
  overlayOpen = false,
  terminalSlotRef,
}: {
  active: PanelId;
  onChange: (id: PanelId) => void;
  /** Collapse the whole dock (head X button). */
  onCloseDock?: () => void;
  /** Controlled preview file (lifted so conversation cards can open it). */
  previewPath?: string | null;
  onPreviewPathChange?: (path: string | null) => void;
  /** A modal overlay (settings/palette) is open: the native browser
   *  view must hide itself so it doesn't paint over the overlay. */
  overlayOpen?: boolean;
  /** Host element for the terminal panel when it lives in the dock;
   *  the shell portals TerminalPanel here (or into the bottom bar)
   *  so switching placement never unmounts the terminal session. */
  terminalSlotRef?: (el: HTMLDivElement | null) => void;
}) {
  const { state } = useHarness();
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const diffCount = session?.diff.length ?? 0;
  const [internalPath, setInternalPath] = useState<string | null>(null);
  const previewPath = controlledPath !== undefined ? controlledPath : internalPath;
  const setPreviewPath = (path: string | null) => {
    if (onPreviewPathChange) onPreviewPathChange(path);
    else setInternalPath(path);
  };
  const openPreview = (path: string) => {
    setPreviewPath(path);
    onChange("preview");
  };

  // Keep the terminal slot mounted (hidden) after first activation:
  // conditional rendering here unmounted the portal target on every
  // panel switch, destroying xterm state (the PTY survives server-
  // side, but scrollback/selection were rebuilt from replay).
  const [terminalEverOpened, setTerminalEverOpened] = useState(false);
  useEffect(() => {
    if (active === "terminal") setTerminalEverOpened(true);
  }, [active]);

  const progressCount = state.todos.filter((t) => t.status !== "completed").length;
  const tabs = useMemo(
    () =>
      TABS.map((t) => ({
        ...t,
        count:
          t.id === "changes" || t.id === "deliverables"
            ? diffCount
            : t.id === "progress"
              ? progressCount || undefined
              : undefined,
      })),
    [diffCount, progressCount],
  );

  return (
    <>
      {/* head: fixed 44px, transparent. Self-drawn caption buttons
          sit at this head's right end (window top-right while the
          dock is open), so no overlay width needs reserving. */}
      <ColumnHead className="drag px-2.5">
        <TabStrip
          tabs={tabs}
          value={active}
          onChange={onChange}
          ariaLabel="工作面板"
          className="no-drag"
          iconOnly
        />
        <span className="sr-only">当前面板 {TABS.find((t) => t.id === active)?.label}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {onCloseDock && (
            <IconButton label="收起工作面板" icon={X} iconSize="sm" onClick={onCloseDock} />
          )}
          <CaptionButtons />
        </div>
      </ColumnHead>

      {/* ARIA contract: the TabStrip's role="tab" needs a matching
          tabpanel labelled by the active tab — carried by the body
          itself so no wrapper disturbs the height chain. */}
      <ColumnBody
        role="tabpanel"
        id={`tabpanel-${active}`}
        aria-labelledby={`tab-${active}`}
        tabIndex={0}
      >
        {active === "overview" && (
          <OverviewPanel
            onOpenPreview={openPreview}
            onShowDeliverables={() => onChange("deliverables")}
          />
        )}
        {active === "changes" && <ChangesPanel />}
        {active === "files" && <FilesPanel onLeafClick={openPreview} />}
        {terminalEverOpened && (
          <div
            ref={terminalSlotRef}
            className={active === "terminal" ? "h-full w-full" : "hidden"}
          />
        )}
        {active === "browser" && <BrowserPanel covered={overlayOpen} />}
        {active === "deliverables" && (
          <DeliverablesPanel
            onOpenPreview={openPreview}
            onShowChanges={() => onChange("changes")}
          />
        )}
        {active === "preview" && (
          <PreviewPanel
            path={previewPath}
            cwd={session?.cwd}
            onClose={() => setPreviewPath(null)}
          />
        )}
        {active === "progress" && <ProgressPanel />}
        {active === "plugins" && <PluginsPanel />}
        {active === "mcp" && <McpPanel />}
      </ColumnBody>
    </>
  );
}

