import { FileText } from "lucide-react";
import type { FilesNode } from "../../types/harness";
import { openPreview } from "../../lib/previewBridge";

/**
 * Inline deliverable card(s) under an assistant reply: each created file
 * with a button into the Preview tab (never a fake action).
 */
export function FilesCard({ node }: { node: FilesNode }) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-1.5">
      {node.paths.map((path) => {
        const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
        const dot = name.lastIndexOf(".");
        const ext = dot > 0 ? name.slice(dot + 1).toUpperCase() : "";
        return (
          <div
            key={path}
            className="flex items-center gap-2.5 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-3 py-2"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-canvas)] text-[var(--color-muted)]">
              <FileText size={15} strokeWidth={1.5} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]" title={path}>
                {name}
              </span>
              {ext && (
                <span className="block text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {ext} 文件
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={() => openPreview(path)}
              className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-2.5 py-1 text-[length:var(--font-size-meta)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]"
            >
              打开文件
            </button>
          </div>
        );
      })}
    </div>
  );
}
