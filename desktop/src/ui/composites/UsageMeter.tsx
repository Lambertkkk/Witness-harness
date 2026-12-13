import { cn } from "../../lib/cn";
import { ProgressRing } from "../primitives/Progress";
import { Tip } from "../../components/ui/tooltip";
import { formatTokens } from "../../lib/format";

/**
 * L2 UsageMeter — capacity remaining, as a ring.
 *
 * A ring reads as "how much is left" at a glance without a number competing
 * with the numbers already in the topbar. It is a thin composite over
 * `ProgressRing`: the meter used to carry its own SVG, which meant two
 * different rings could disagree about stroke, easing and threshold colour.
 *
 * The ring turns amber past 80% — the only place a semantic colour appears in
 * the header, and only when there is actually something to warn about.
 */
export function UsageMeter({
  tokensIn,
  tokensOut,
  limit = 128_000,
  size = 18,
}: {
  tokensIn: number;
  tokensOut: number;
  limit?: number;
  size?: number;
}) {
  const rawUsed = tokensIn + tokensOut;
  const used = Number.isFinite(rawUsed) ? Math.max(0, rawUsed) : 0;
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? limit : 128_000;
  const pct = Math.min(100, (used / safeLimit) * 100);
  const nearLimit = pct > 80;

  return (
    <Tip
      label={
        <span className="font-code">
          上下文 {formatTokens(used)} / {formatTokens(safeLimit)}（{pct.toFixed(0)}%）
        </span>
      }
    >
      <span className="grid place-items-center" aria-hidden>
        <ProgressRing
          value={pct}
          size={size}
          stroke={2}
          tone={nearLimit ? "warning" : "accent"}
          label={`上下文用量 ${pct.toFixed(0)}%`}
        />
      </span>
    </Tip>
  );
}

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
