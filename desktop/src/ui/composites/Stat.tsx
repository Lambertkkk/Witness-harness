import { cn } from "../../lib/cn";
import { Text } from "../primitives/Text";

/**
 * L2 Stat — a number that means something.
 *
 * Diff totals (`+30 −9`), file counts, durations and token usage all want the
 * same treatment: the number is the loudest thing, the label is quiet, and the
 * sign colours are the diff tokens rather than a generic red/green pair.
 *
 * Nothing here animates — a count that ticks is a count you cannot read.
 */

export function Stat({
  value,
  label,
  tone = "neutral",
  align = "left",
  className,
}: {
  value: React.ReactNode;
  /** Omit for a bare number in a header. */
  label?: string;
  tone?: "neutral" | "add" | "del" | "accent" | "muted";
  align?: "left" | "right";
  className?: string;
}) {
  const color =
    tone === "add"
      ? "text-[var(--color-add)]"
      : tone === "del"
        ? "text-[var(--color-del)]"
        : tone === "accent"
          ? "text-[var(--color-accent)]"
          : tone === "muted"
            ? "text-[var(--color-muted)]"
            : "text-[var(--color-secondary)]";

  return (
    <span
      className={cn(
        "inline-flex flex-col",
        align === "right" && "items-end",
        className,
      )}
    >
      <Text as="span" size="meta" weight="medium" className={cn("tabular-nums", color)}>
        {value}
      </Text>
      {label && (
        <Text as="span" size="caption" tone="muted">
          {label}
        </Text>
      )}
    </span>
  );
}

/**
 * The `+30 −9` pair used by the changes panel and the tab badge.
 * Additions read as the add token, deletions as the del token — both
 * desaturated so a large diff does not turn the header into a traffic light.
 */
export function DiffStat({
  add,
  del,
  className,
}: {
  add: number;
  del: number;
  className?: string;
}) {
  if (add === 0 && del === 0) {
    return (
      <Text size="meta" tone="muted" numeric className={className}>
        无变更
      </Text>
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-2 tabular-nums", className)}>
      {add > 0 && (
        <Text size="meta" tone="primary" numeric className="text-[var(--color-add)]">
          +{add}
        </Text>
      )}
      {del > 0 && (
        <Text size="meta" tone="primary" numeric className="text-[var(--color-del)]">
          −{del}
        </Text>
      )}
    </span>
  );
}

/** A compact `label value` line — status bars, metadata strips, key facts. */
export function KeyValue({
  label,
  value,
  className,
}: {
  label: string;
  value: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("flex items-baseline gap-2", className)}>
      <Text as="span" size="caption" tone="muted" className="shrink-0">
        {label}
      </Text>
      <Text as="span" size="meta" tone="secondary" truncate className="min-w-0 tabular-nums">
        {value}
      </Text>
    </span>
  );
}
