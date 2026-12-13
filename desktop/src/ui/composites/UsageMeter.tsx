import { cn } from "../../lib/cn";

// NOTE: the UsageMeter ring that used to live here was removed — it
// had no render point anywhere in the shell (dead component).

/**
 * L2 FilterRow — the chip strip that narrows a list.
 *
 * Status filters in the sidebar and file filters in the tree share one shape:
 * a selected chip, its count, and a wash that is the hover colour rather than
 * an accent fill. Filters are never primary actions, so none of them is.
 */
export function FilterRow<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: Array<{ value: T; label: string; count?: number }>;
  value: T | null;
  onChange: (value: T | null) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn("flex flex-wrap items-center gap-1", className)}
    >
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(selected ? null : option.value)}
            className={cn(
              "focus-ring inline-flex h-6 items-center gap-1 rounded-[var(--radius-chip)]",
              "px-1.5 text-[length:var(--font-size-caption)] transition-colors duration-[var(--dur-fast)]",
              selected
                ? "bg-[var(--color-elevated)] text-[var(--color-primary)] shadow-[var(--shadow-card)]"
                : "text-[var(--color-muted)] hover:bg-[var(--color-hover)] hover:text-[var(--color-secondary)]",
            )}
          >
            {option.label}
            {option.count !== undefined && (
              <span className="tabular-nums opacity-70">{option.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
