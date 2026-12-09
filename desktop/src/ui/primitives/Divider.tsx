import { cn } from "../../lib/cn";

/**
 * L1 Divider — the 1px line.
 *
 * Lines make order; colour bands cut the screen. Every separation in the
 * product is a line with `--color-line` (or `--color-line-strong` when it must
 * read across a gap), never a change of background.
 */

export function Divider({
  orientation = "horizontal",
  strong = false,
  inset = false,
  className,
}: {
  orientation?: "horizontal" | "vertical";
  strong?: boolean;
  /** Pull the line in by the standard gutter when it sits inside padding. */
  inset?: boolean;
  className?: string;
}) {
  const color = strong ? "var(--color-line-strong)" : "var(--color-line)";
  if (orientation === "vertical") {
    return (
      <span
        aria-hidden
        className={cn("shrink-0 self-stretch", className)}
        style={{ width: 1, background: color }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn("block w-full shrink-0", inset && "mx-[var(--block-pad-x)]", className)}
      style={{ height: 1, background: color }}
    />
  );
}
