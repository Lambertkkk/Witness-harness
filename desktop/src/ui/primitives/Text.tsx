import { cn } from "../../lib/cn";

/**
 * L1 Text — six steps × three tones × three weights, and nothing else.
 *
 * Hierarchy comes from the STEP and the TONE, never from an ad-hoc font size,
 * so a title in one panel is the same size as a title in another panel. The
 * component refuses a `fontSize` prop on purpose: adding a size means adding a
 * step to the scale in token-values.mjs.
 *
 *   sizes  caption 11 · group 12 · meta 12.5 · body 14 · section 16 · welcome 22
 *   tones  primary · secondary · muted
 *   weight regular 400 · medium 500 · semibold 600
 */

export type TextSize = "caption" | "group" | "meta" | "body" | "section" | "welcome";
export type TextTone = "primary" | "secondary" | "muted";
export type TextWeight = "regular" | "medium" | "semibold";

const SIZE: Record<TextSize, string> = {
  caption: "text-[length:var(--font-size-caption)]",
  group: "text-[length:var(--font-size-group)]",
  meta: "text-[length:var(--font-size-meta)]",
  body: "text-[length:var(--font-size-body)]",
  section: "text-[length:var(--font-size-section)]",
  welcome: "text-[length:var(--font-size-welcome)]",
};

const TONE: Record<TextTone, string> = {
  primary: "text-[var(--color-primary)]",
  secondary: "text-[var(--color-secondary)]",
  muted: "text-[var(--color-muted)]",
};

const WEIGHT: Record<TextWeight, string> = {
  regular: "font-[weight:var(--font-weight-regular)]",
  medium: "font-[weight:var(--font-weight-medium)]",
  semibold: "font-[weight:var(--font-weight-semibold)]",
};

export function Text({
  size = "body",
  tone = "secondary",
  weight = "regular",
  as: Tag = "span",
  numeric = false,
  truncate = false,
  className,
  children,
}: {
  size?: TextSize;
  tone?: TextTone;
  weight?: TextWeight;
  as?: "span" | "p" | "div" | "h1" | "h2" | "h3" | "label" | "strong" | "em";
  /** Tabular figures for counts, diffs and usage numbers. */
  numeric?: boolean;
  truncate?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Tag
      className={cn(
        "m-0 leading-[var(--line-height-normal)]",
        SIZE[size],
        TONE[tone],
        WEIGHT[weight],
        numeric && "tabular-nums",
        truncate && "truncate",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
