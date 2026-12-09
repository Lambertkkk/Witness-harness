/**
 * L1 — design-system primitives.
 *
 * Business components import from here (or from `../components/ui`, which
 * re-exports the wrapped versions). Nothing outside this folder may declare a
 * colour, a radius or a font size; `pnpm check:ui` enforces it.
 */

export { Block } from "./primitives/Block";
export { Button, type ButtonProps } from "./primitives/Button";
export { Chip, CountChip, type ChipTone } from "./primitives/Chip";
export { Divider } from "./primitives/Divider";
export { Icon, type IconSize } from "./primitives/Icon";
export { IconButton, type IconButtonVariant } from "./primitives/IconButton";
export { Logo } from "./primitives/Logo";
export { Progress, ProgressRing } from "./primitives/Progress";
export { ScrollArea } from "./primitives/ScrollArea";
export { Segmented, type SegmentOption } from "./primitives/Segmented";
export { StatusDot, ToolDot, dotLabel, sessionStatusLabel, type DotState } from "./primitives/StatusDot";
export {
  Gutter,
  Surface,
  SurfaceBody,
  SurfaceFoot,
  SurfaceHead,
  type SurfaceTone,
} from "./primitives/Surface";
export { Text, type TextSize, type TextTone, type TextWeight } from "./primitives/Text";

export { aliasMap, designRules, resolveTheme, themes, type ThemeName } from "./tokens";
