import * as React from "react";
import { cn } from "../../lib/cn";

/**
 * L1 Segmented — the two-or-three choice that is not a menu.
 *
 * Local/Cloud, compact/comfortable, dark/light: options that change what the
 * screen *is* rather than what it *contains*. One selected segment at a time,
 * raised above the track by the card shadow instead of a second accent colour.
 *
 * Keyboard: arrows move and select, Home/End jump — standard radiogroup.
 */

export interface SegmentOption<T extends string> {
  value: T;
  label: React.ReactNode;
  /** Optional leading glyph for segments that read better with an icon. */
  icon?: React.ReactNode;
  title?: string;
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = "sm",
  fill = false,
  ariaLabel,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: SegmentOption<T>[];
  size?: "sm" | "md";
  /** Stretch segments equally instead of hugging their labels. */
  fill?: boolean;
  ariaLabel: string;
  className?: string;
}) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const move = (from: number, delta: number) => {
    const next = (from + delta + options.length) % options.length;
    refs.current[next]?.focus();
    onChange(options[next].value);
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex gap-0.5 rounded-[var(--radius-control)] border border-[var(--color-line)] p-0.5",
        "bg-[var(--color-canvas)]",
        className,
      )}
    >
      {options.map((option, i) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            title={option.title}
            onClick={() => onChange(option.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                move(i, 1);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                move(i, -1);
              } else if (e.key === "Home") {
                e.preventDefault();
                move(-1, 1);
              } else if (e.key === "End") {
                e.preventDefault();
                move(0, options.length - 1);
              }
            }}
            className={cn(
              "focus-ring inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-chip)]",
              "transition-colors duration-[var(--dur-fast)]",
              size === "sm" ? "h-6 px-2 text-[length:var(--font-size-meta)]" : "h-7 px-2.5 text-[length:var(--font-size-body)]",
              fill && "flex-1",
              selected
                ? "bg-[var(--color-elevated)] text-[var(--color-primary)] shadow-[var(--shadow-card)]"
                : "text-[var(--color-muted)] hover:text-[var(--color-secondary)]",
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
