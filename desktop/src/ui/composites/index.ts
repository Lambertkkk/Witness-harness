/**
 * L2 — composites.
 *
 * Business-semantic shapes built ONLY from L1 primitives. Nothing here
 * declares a colour, a radius or a font size; `pnpm check:ui` enforces that.
 *
 * Features (src/components) compose these — they decide what goes in a row,
 * never what a row looks like.
 */

export {
  Panel,
  PanelBody,
  PanelFooter,
  PanelHeader,
  PanelSection,
  SectionLabel,
  type PanelTone,
} from "./Panel";
export { ListGroup, ListRow } from "./ListRow";
export { TabMeta, TabPanel, TabStrip, type TabItem } from "./TabStrip";
export { ActionCluster, CopyAction, type ClusterAction } from "./ActionCluster";
export { DiffStat, KeyValue, Stat } from "./Stat";
export { FileChip, InlineCode, type FileStatus } from "./FileChip";
export { EmptyState } from "./EmptyState";
export { ConversationSkeleton, SidebarSkeleton, Skeleton } from "./Skeleton";
export { FilterRow, UsageMeter } from "./UsageMeter";
