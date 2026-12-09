import type { LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";

/**
 * L1 Icon — the single lucide wrapper.
 *
 * Icons are 16px at stroke 1.5 by default because that is the density the
 * workbench is tuned for; `sm`/`lg` exist for the two places that genuinely
 * differ (compact rows, empty states). No emoji, no filled/outline mixing, no
 * colour of its own — an icon inherits the text colour around it.
 */

export type IconSize = "sm" | "md" | "lg";

const SIZE: Record<IconSize, string> = {
  sm: "h-[var(--icon-size-sm)] w-[var(--icon-size-sm)]",
  md: "h-[var(--icon-size)] w-[var(--icon-size)]",
  lg: "h-[var(--icon-size-lg)] w-[var(--icon-size-lg)]",
};

export function Icon({
  icon: IconComponent,
  size = "md",
  className,
  strokeWidth,
  ...rest
}: {
  icon: LucideIcon;
  size?: IconSize;
  className?: string;
  strokeWidth?: number;
} & Omit<React.SVGProps<SVGSVGElement>, "children">) {
  return (
    <IconComponent
      aria-hidden
      focusable="false"
      strokeWidth={strokeWidth ?? 1.5}
      className={cn("shrink-0", SIZE[size], className)}
      {...rest}
    />
  );
}
