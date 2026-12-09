import type { LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import { Block } from "../primitives/Block";
import { Icon, type IconSize } from "../primitives/Icon";
import { Text } from "../primitives/Text";

/**
 * L2 Panel — a Block that carries a header, body, sections and a footer.
 *
 * This shell existed four times over with four different paddings: the tool
 * row used 12/8, the approval card 16/10, the code block a 32px strip, and the
 * error card did not use Block at all and painted itself the canvas colour.
 * One shell means one padding vocabulary:
 *
 *   header  32px  · px-3   (or a full-width interactive row)
 *   body         · px-4 py-3
 *   section      · px-4 py-3 + 1px top divider
 *   footer       · px-3 py-2 + 1px top divider
 *
 * `tone="danger"` keeps the same geometry and only swaps the border/label
 * colour, so an error reads as the same material as everything else.
 */

export type PanelTone = "default" | "quiet" | "danger";

const TONE: Record<PanelTone, string> = {
  default: "border-[var(--color-line)]",
  quiet: "border-[var(--color-line)]",
  danger: "border-[var(--color-danger)]/40",
};

export function Panel({
  tone = "default",
  className,
  children,
  as: Tag = "div",
}: {
  tone?: PanelTone;
  className?: string;
  children: React.ReactNode;
  as?: "div" | "section" | "article";
}) {
  return (
    <Block
      as={Tag}
      pad={false}
      className={cn("overflow-hidden", TONE[tone], tone === "quiet" && "bg-transparent", className)}
    >
      {children}
    </Block>
  );
}

export function PanelHeader({
  icon,
  title,
  meta,
  leading,
  actions,
  trailing,
  tone = "default",
  titleVariant = "label",
  interactive = false,
  onClick,
  "aria-expanded": ariaExpanded,
  className,
}: {
  /** Single 16px icon at the start of the header. */
  icon?: LucideIcon;
  /** Header text. Optional when `leading` already identifies the panel. */
  title?: React.ReactNode;
  /** Whatever sits after the title — a path, a tool name, a duration. */
  meta?: React.ReactNode;
  /** Replaces `icon` when the leading slot is richer than one glyph. */
  leading?: React.ReactNode;
  /** Right-aligned controls (copy, wrap, open…). */
  actions?: React.ReactNode;
  /** Right-aligned static content (a chip, a status). */
  trailing?: React.ReactNode;
  tone?: PanelTone;
  /**
   * `label` is the uppercase section caption used by approval and error
   * headers; `code` is a literal — a tool name or a language — which must
   * never be uppercased or set in the UI face.
   */
  titleVariant?: "label" | "code";
  /** Renders the whole header as a button — for collapsible rows. */
  interactive?: boolean;
  onClick?: () => void;
  "aria-expanded"?: boolean;
  className?: string;
}) {
  const danger = tone === "danger";

  const inner = (
    <>
      {leading}
      {!leading && icon && (
        <Icon
          icon={icon}
          className={danger ? "text-[var(--color-danger)]" : "text-[var(--color-accent)]"}
        />
      )}
      {title &&
        (titleVariant === "code" ? (
          <Text
            as="span"
            size="meta"
            weight="medium"
            className={cn(
              "shrink-0 font-code",
              danger ? "text-[var(--color-danger)]" : "text-[var(--color-primary)]",
            )}
          >
            {title}
          </Text>
        ) : (
          <Text
            as="span"
            size="caption"
            weight="semibold"
            className={cn(
              "shrink-0 uppercase tracking-[var(--group-title-letter-spacing)]",
              danger ? "text-[var(--color-danger)]" : "text-[var(--color-secondary)]",
            )}
          >
            {title}
          </Text>
        ))}
      {meta && (
        <Text as="span" size="meta" tone="muted" className="min-w-0 truncate font-code">
          {meta}
        </Text>
      )}
      {trailing && <span className="ml-auto shrink-0">{trailing}</span>}
      {actions && (
        <span className={cn("flex shrink-0 items-center gap-0.5", !trailing && "ml-auto")}>
          {actions}
        </span>
      )}
    </>
  );

  const base = cn(
    "flex items-center gap-2 border-b border-[var(--color-line)] px-3",
    danger && "border-[var(--color-danger)]/25",
    className,
  );

  if (interactive) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-expanded={ariaExpanded}
        className={cn(
          base,
          "h-8 w-full text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]",
        )}
      >
        {inner}
      </button>
    );
  }

  return <div className={cn(base, "h-8")}>{inner}</div>;
}

/** The scrollable, padded region of a panel. */
export function PanelBody({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={cn("px-4 py-3", className)}>{children}</div>;
}

/** A labelled region inside the body, separated by one hairline. */
export function PanelSection({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("border-t border-[var(--color-line)] px-4 py-3 first:border-t-0", className)}>
      <div className="mb-1.5">
        <SectionLabel>{label}</SectionLabel>
      </div>
      {children}
    </div>
  );
}

/** Actions, decisions or metadata pinned to the bottom of a panel. */
export function PanelFooter({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 border-t border-[var(--color-line)] px-3 py-2",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** The uppercase caption that labels every group in the product. */
export function SectionLabel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Text
      as="span"
      size="caption"
      weight="semibold"
      tone="muted"
      className={cn("uppercase tracking-[var(--group-title-letter-spacing)]", className)}
    >
      {children}
    </Text>
  );
}

/** Convenience for the two icon sizes the panels actually use. */
export type { IconSize };
