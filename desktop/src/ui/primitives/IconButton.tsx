import type { LucideIcon } from "lucide-react";
import * as React from "react";
import { cn } from "../../lib/cn";
import { Icon, type IconSize } from "./Icon";

/**
 * L1 IconButton — the 28×28 square action.
 *
 * Icon-only controls must still have an accessible name, so `label` is
 * required: it becomes both `aria-label` and the tooltip. There is no variant
 * that paints itself — an icon button is a ghost that reveals a wash on hover.
 */

export type IconButtonVariant = "ghost" | "outline" | "solid";

const VARIANT: Record<IconButtonVariant, string> = {
  ghost: "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]",
  outline:
    "border border-[var(--color-line)] text-[var(--color-secondary)] hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]",
  solid:
    "bg-[var(--color-elevated)] text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]",
};

export const IconButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    /** Required accessible name — icon-only controls have no visible text. */
    label: string;
    icon: LucideIcon;
    variant?: IconButtonVariant;
    active?: boolean;
    iconSize?: IconSize;
    /** Renders a pressed state without changing the background colour. */
    pressed?: boolean;
  }
>(function IconButton(
  { label, icon, variant = "ghost", active, pressed, iconSize = "md", className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={cn(
        "focus-ring inline-grid shrink-0 place-items-center rounded-[var(--radius-control)]",
        "transition-colors duration-[var(--dur-fast)] disabled:pointer-events-none disabled:opacity-45",
        VARIANT[variant],
        active && "bg-[var(--color-active)] text-[var(--color-primary)]",
        className,
      )}
      style={{ width: "var(--icon-button-size)", height: "var(--icon-button-size)" }}
      {...props}
    >
      <Icon icon={icon} size={iconSize} />
    </button>
  );
});
