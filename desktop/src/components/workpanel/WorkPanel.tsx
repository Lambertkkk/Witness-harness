import { useMemo } from "react";
import { useHarness } from "../../state/store";
import { cn } from "../../lib/cn";
import { IS_ELECTRON } from "../../lib/electron";
import { ColumnBody, ColumnHead } from "../layout/Column";
import { TabStrip } from "../../ui/composites/TabStrip";
import { ChangesPanel } from "./ChangesPanel";
import { FilesPanel } from "./FilesPanel";
import { PreviewPanel } from "./PreviewPanel";
import { TerminalPanel } from "./TerminalPanel";

export type PanelId = "changes" | "files" | "terminal" | "preview";

const TABS: Array<{ id: PanelId; label: string }> = [
  { id: "changes", label: "变更" },
  { id: "files", label: "文件" },
  { id: "terminal", label: "终端" },
  { id: "preview", label: "预览" },
];

export function WorkPanel({
  active,
  onChange,
}: {
  active: PanelId;
  onChange: (id: PanelId) => void;
}) {
  const { state } = useHarness();
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const diffCount = session?.diff.length ?? 0;

  const tabs = useMemo(
    () => TABS.map((t) => ({ ...t, count: t.id === "changes" ? diffCount : undefined })),
    [diffCount],
  );

  return (
    <>
      {/* head: fixed 44px, transparent, one 1px bottom divider */}
      <ColumnHead className={cn("px-1.5", IS_ELECTRON && "pr-36")}>
        <TabStrip tabs={tabs} value={active} onChange={onChange} ariaLabel="工作面板" />
        <span className="sr-only">当前面板 {TABS.find((t) => t.id === active)?.label}</span>
      </ColumnHead>

      <ColumnBody>
        {active === "changes" && <ChangesPanel />}
        {active === "files" && <FilesPanel onLeafClick={() => onChange("changes")} />}
        {active === "terminal" && <TerminalPanel />}
        {active === "preview" && <PreviewPanel />}
      </ColumnBody>
    </>
  );
}

