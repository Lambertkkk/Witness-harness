import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Shared secondary header for every right-dock panel (变更/文件/终端/预览/
 * 插件/MCP): 28px row, muted icon + title, optional meta, flexible middle
 * slot (e.g. the preview address field), and right-aligned actions.
 * One implementation so all six panels speak the same visual language.
 */
export function DockHead({
  icon: Icon,
  title,
  meta,
  actions,
  children,
}: {
  /** Optional: the tab strip above already names the panel. */
  icon?: LucideIcon;
  title?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-[var(--color-line)] px-2.5">
      {Icon && (
        <Icon size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
      )}
      {title && (
        <span className="shrink-0 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
          {title}
        </span>
      )}
      {meta && <div className="flex min-w-0 items-center [&>*]:truncate">{meta}</div>}
      {children && <div className="flex min-w-0 flex-1 items-center">{children}</div>}
      {actions && <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}
