import { cn } from "../../lib/cn";

/**
 * L1 Block — the ONE content-block shape.
 *
 * User messages, assistant groups, tool-call rows, code blocks, approval cards
 * and empty states all inherit this exact skin, so the transcript reads as one
 * block language instead of a terminal dump:
 *
 *   background : var(--color-elevated)
 *   border     : 1px var(--color-line)
 *   highlight  : inset 0 1px 0 rgba(255,255,255,.045)  (via --shadow-card)
 *   radius     : var(--radius-block)
 *   padding    : var(--block-pad-y) / var(--block-pad-x)
 *
 * `quiet` drops the fill and the shadow and keeps the border — for inline rows
 * that must stay part of the column surface rather than float above it.
 */
export function Block({
  className,
  children,
  tone = "default",
  as: Tag = "div",
  pad = true,
}: {
  className?: string;
  children: React.ReactNode;
  /** `default` floats; `quiet` keeps only the border. */
  tone?: "default" | "quiet";
  as?: "div" | "section" | "article";
  /** Set false when the block is only a frame (e.g. a wrapper around rows). */
  pad?: boolean;
}) {
  return (
    <Tag
      className={cn(
        "rounded-[var(--radius-block)] border border-[var(--color-line)]",
        tone === "default"
          ? "bg-[var(--color-elevated)] shadow-[var(--shadow-card)]"
          : "bg-transparent",
        pad && "px-[var(--block-pad-x)] py-[var(--block-pad-y)]",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
