import { cn } from "../../lib/cn";

/**
 * L1 Progress — a bar for quantities, a ring for one share.
 *
 * Usage is the only thing that animates: the bar eases its width, the ring
 * eases its dash offset. Neither carries a label — the number next to it does
 * the talking, which keeps the layout doing the explaining.
 */

function clamp(value: number) {
  return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
}

export function Progress({
  value,
  max = 100,
  tone = "accent",
  label,
  className,
}: {
  value: number;
  max?: number;
  tone?: "accent" | "success" | "warning" | "danger";
  /** Accessible name; the bar itself shows no text. */
  label: string;
  className?: string;
}) {
  const pct = clamp((value / max) * 100);
  const color =
    tone === "success"
      ? "var(--color-add)"
      : tone === "warning"
        ? "var(--color-warning)"
        : tone === "danger"
          ? "var(--color-danger)"
          : "var(--color-accent)";

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={max}
      className={cn(
        "h-1 w-full overflow-hidden rounded-full bg-[var(--color-line)]",
        className,
      )}
    >
      <div
        className="h-full rounded-full transition-[width] duration-[var(--dur-base)] [transition-timing-function:var(--ease-out)]"
        style={{ width: `${pct}%`, background: color }}
      />
    </div>
  );
}

/** A share of a whole — usage ring, completion, budget left. */
export function ProgressRing({
  value,
  max = 100,
  size = 16,
  stroke = 2,
  tone = "accent",
  label,
  children,
  className,
}: {
  value: number;
  max?: number;
  size?: number;
  stroke?: number;
  tone?: "accent" | "success" | "warning" | "danger";
  label: string;
  children?: React.ReactNode;
  className?: string;
}) {
  const pct = clamp((value / max) * 100);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const color =
    tone === "success"
      ? "var(--color-add)"
      : tone === "warning"
        ? "var(--color-warning)"
        : tone === "danger"
          ? "var(--color-danger)"
          : "var(--color-accent)";

  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={max}
      className={cn("relative inline-grid shrink-0 place-items-center", className)}
      style={{ width: size, height: size }}
    >
      <svg
        aria-hidden
        viewBox={`0 0 ${size} ${size}`}
        width={size}
        height={size}
        className="absolute inset-0 -rotate-90"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--color-line)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - (c * pct) / 100}
          className="transition-[stroke-dashoffset] duration-[var(--dur-base)] [transition-timing-function:var(--ease-out)]"
        />
      </svg>
      {children}
    </span>
  );
}
