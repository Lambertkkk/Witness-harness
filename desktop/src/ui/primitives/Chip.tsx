import { cn } from "../../lib/cn";
import { Icon, type IconSize } from "./Icon";
import type { LucideIcon } from "lucide-react";

/**
 * L1 Chip — a compact label or count.
 *
 * Two shapes only: a **label** (path, model, tag) and a **count** (a number in
 * a soft accent pill). Chips never compete with the primary action: they are
 * outlined or soft-filled, never a solid accent.
 */

export type ChipTone = "neutral" | "accent" | "success" | "warning" | "danger";

const TONE: Record<ChipTone, string> = {
  neutral:
    "border border-[var(--color-line)] bg-[var(--color-elevated)] text-[var(--color-secondary)]",
  accent:
    "border border-transparent bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
  success: "border border-transparent bg-[var(--color-add-soft)] text-[var(--color-add)]",
  warning:
    "border border-[var(--color-warning)]/40 bg-transparent text-[var(--color-warning)]",
  danger:
    "border border-[var(--color-danger)]/40 bg-transparent text-[var(--color-danger)]",
};

export function Chip({
  children,
  tone = "neutral",
  icon,
  iconSize = "sm",
  numeric = false,
  className,
}: {
  children: React.ReactNode;
  tone?: ChipTone;
  icon?: LucideIcon;
  iconSize?: IconSize;
  /** Tabular figures for counts. */
  numeric?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 rounded-[var(--radius-chip)]",
        "px-1.5 py-0.5 text-[length:var(--font-size-caption)] leading-[var(--line-height-tight)]",
        numeric && "tabular-nums",
        TONE[tone],
        className,
      )}
    >
      {icon && <Icon icon={icon} size={iconSize} />}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A count pill — same material, numbers only, right-aligned by the caller. */
export function CountChip({
  value,
  tone = "neutral",
  className,
}: {
  value: number | string;
  tone?: ChipTone;
  className?: string;
}) {
  return (
    <Chip tone={tone} numeric className={cn("min-w-5 justify-center px-1", className)}>
      {value}
    </Chip>
  );
}
