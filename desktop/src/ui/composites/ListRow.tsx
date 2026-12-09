import type { LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import { Icon, type IconSize } from "../primitives/Icon";
import { StatusDot, type DotState } from "../primitives/StatusDot";
import { Text } from "../primitives/Text";

/**
 * L2 ListRow — one row of any list in the product.
 *
 * Session rows, file rows, command-palette items and settings rows all want
 * the same thing: a leading glyph, a title, an optional second line, and a
 * trailing slot — with one hover wash and one selected treatment. Defining it
 * once is what makes a row in the sidebar feel like a row in the file tree.
 *
 * Hierarchy comes from tone and size, never from a colour the row invents.
 */

export function ListRow({
  icon,
  dot,
  title,
  subtitle,
  trailing,
  leading,
  selected = false,
  indent = false,
  onClick,
  href,
  className,
  titleClassName,
  children,
}: {
  icon?: LucideIcon;
  /** A status dot instead of a glyph. */
  dot?: DotState;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Right-hand slot: duration, count, chevron, action cluster. */
  trailing?: React.ReactNode;
  /** Richer leading slot than one glyph (a checkbox, an avatar). */
  leading?: React.ReactNode;
  selected?: boolean;
  /** One indentation step, for nested rows. */
  indent?: boolean;
  onClick?: () => void;
  href?: string;
  className?: string;
  titleClassName?: string;
  /** Extra lines rendered under the title. */
  children?: React.ReactNode;
}) {
  const body = (
    <>
      <span className="flex shrink-0 items-center gap-2">
        {leading}
        {dot && <StatusDot state={dot} />}
        {!dot && icon && (
          <Icon
            icon={icon}
            size="sm"
            className={selected ? "text-[var(--color-primary)]" : "text-[var(--color-muted)]"}
          />
        )}
      </span>

      <span className="flex min-w-0 flex-1 flex-col">
        <Text
          as="span"
          size="meta"
          truncate
          tone={selected ? "primary" : "secondary"}
          weight={selected ? "medium" : "regular"}
          className={cn("leading-[var(--line-height-tight)]", titleClassName)}
        >
          {title}
        </Text>
        {subtitle && (
          <Text as="span" size="caption" tone="muted" truncate className="mt-0.5">
            {subtitle}
          </Text>
        )}
        {children}
      </span>

      {trailing && <span className="flex shrink-0 items-center gap-1.5">{trailing}</span>}
    </>
  );

  const base = cn(
    "group flex w-full items-center gap-2 rounded-[var(--sidebar-item-radius)] text-left",
    "transition-colors duration-[var(--dur-fast)]",
    indent ? "pl-7 pr-2" : "px-[var(--sidebar-item-pad-x)]",
    "py-1.5",
    selected
      ? "bg-[var(--color-hover)] text-[var(--color-primary)]"
      : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]",
    className,
  );

  if (href) {
    return (
      <a href={href} className={base}>
        {body}
      </a>
    );
  }

  if (!onClick) {
    return <div className={base}>{body}</div>;
  }

  return (
    <button type="button" onClick={onClick} className={base}>
      {body}
    </button>
  );
}

/** A list section: label + rows, no card around it. */
export function ListGroup({
  label,
  count,
  children,
  className,
}: {
  label: string;
  count?: number;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col", className)}>
      <div className="flex items-center gap-2 px-[var(--sidebar-item-pad-x)] pb-1 pt-2.5">
        <Text
          as="span"
          size="group"
          weight="semibold"
          tone="muted"
          truncate
          className="uppercase tracking-[var(--group-title-letter-spacing)]"
        >
          {label}
        </Text>
        {count !== undefined && (
          <Text as="span" size="caption" tone="muted" numeric className="ml-auto">
            {count}
          </Text>
        )}
      </div>
      <div className="flex flex-col gap-0.5">{children}</div>
    </div>
  );
}
