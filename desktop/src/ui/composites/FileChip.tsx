import { FileText } from "lucide-react";
import { cn } from "../../lib/cn";
import { Icon } from "../primitives/Icon";

/** Change status a file chip can carry. */
export type FileStatus = "added" | "modified" | "deleted" | "renamed";

/**
 * L2 InlineCode — code that sits inside a sentence.
 *
 * Deliberately quieter than a fenced block: no header, no gutter, just the
 * code face on a raised chip with a hairline. The same shape is used for file
 * paths, tool names and keyboard hints so a literal always looks like one.
 */
export function InlineCode({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <code
      className={cn(
        "rounded-[var(--radius-tiny)] border border-[var(--color-line)]",
        "bg-[var(--color-elevated)] px-1.5 py-px font-code",
        "text-[length:var(--font-size-meta)] text-[var(--color-secondary)]",
        className,
      )}
    >
      {children}
    </code>
  );
}

/**
 * L2 FileChip — a file reference in prose or in a list.
 *
 * Path segments stay legible because the chip truncates from the left: the
 * filename is what the reader needs, so the directories are what gives way.
 */
export function FileChip({
  path,
  status,
  onClick,
  className,
}: {
  path: string;
  /** Optional change status shown as a trailing word. */
  status?: FileStatus;
  onClick?: () => void;
  className?: string;
}) {
  const parts = path.split(/[\\/]/);
  const name = parts[parts.length - 1];
  const dir = parts.slice(0, -1).join("/");

  const statusLabel =
    status === "added"
      ? "新增"
      : status === "modified"
        ? "修改"
        : status === "deleted"
          ? "删除"
          : status === "renamed"
            ? "重命名"
            : undefined;

  const body = (
    <>
      <Icon icon={FileText} size="sm" className="shrink-0 text-[var(--color-muted)]" />
      <span className="min-w-0 truncate">
        {dir && (
          <span className="text-[var(--color-muted)]">{dir}/</span>
        )}
        <span className="text-[var(--color-secondary)]">{name}</span>
      </span>
      {statusLabel && (
        <span
          className={cn(
            "shrink-0 text-[length:var(--font-size-caption)]",
            status === "added"
              ? "text-[var(--color-add)]"
              : status === "deleted"
                ? "text-[var(--color-del)]"
                : "text-[var(--color-muted)]",
          )}
        >
          {statusLabel}
        </span>
      )}
    </>
  );

  const base = cn(
    "inline-flex max-w-64 items-center gap-1 rounded-[var(--radius-chip)]",
    "border border-[var(--color-line)] bg-[var(--color-elevated)] px-1.5 py-0.5",
    "font-code text-[length:var(--font-size-meta)] leading-[var(--line-height-tight)]",
    onClick &&
      "transition-colors duration-[var(--dur-fast)] hover:border-[var(--color-line-strong)] hover:bg-[var(--color-hover)]",
    className,
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cn(base, "focus-ring text-left")}>
        {body}
      </button>
    );
  }
  return <span className={base}>{body}</span>;
}
