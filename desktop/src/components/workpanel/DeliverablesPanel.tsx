import { FileText, Folder, PackageOpen } from "lucide-react";
import { useHarness } from "../../state/store";
import { EmptyState } from "../../ui/composites/EmptyState";
import { basename } from "../../lib/format";
import { cn } from "../../lib/cn";

const STATUS_LABEL = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  unknown: "变更",
} as const;

/**
 * Deliverables: files this session produced/changed (the workspace diff),
 * one row each. Clicking a row opens it in the Preview tab (Markdown
 * rendered/editable, PDF embedded, Word externally).
 */
export function DeliverablesPanel({
  onOpenPreview,
  onShowChanges,
}: {
  onOpenPreview: (path: string) => void;
  onShowChanges: () => void;
}) {
  const { state } = useHarness();
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const files = session?.diff ?? [];

  const workspaceName =
    (session?.cwd ? basename(session.cwd) : "") || session?.project || "workspace";

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-start gap-2 px-3 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-[length:var(--font-size-section)] font-medium leading-tight text-[var(--color-primary)]">
            交付物
          </p>
          <p className="m-0 mt-0.5 truncate text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            {workspaceName} · {files.length} 个文件，点击打开预览
          </p>
        </div>
        <Folder size={16} strokeWidth={1.5} className="mt-1 shrink-0 text-[var(--color-muted)]" aria-hidden />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {files.length === 0 ? (
          <EmptyState
            icon={PackageOpen}
            text="暂无交付物。让 AI 写文件或改代码后，产出的文件会列在这里。"
            action="查看变更"
            onAction={onShowChanges}
          />
        ) : (
          files.map((file) => {
            const slash = file.path.lastIndexOf("/");
            const dir = slash >= 0 ? file.path.slice(0, slash + 1) : "";
            const base = slash >= 0 ? file.path.slice(slash + 1) : file.path;
            const dot = base.lastIndexOf(".");
            const ext = dot > 0 ? base.slice(dot + 1).toUpperCase() : "";
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => onOpenPreview(file.path)}
                title={`${file.path}（在预览中打开）`}
                className="flex w-full items-center gap-2 border-b border-[var(--color-line)] px-2.5 py-2 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
              >
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-elevated)] text-[var(--color-muted)]">
                  <FileText size={14} strokeWidth={1.5} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-code text-[length:var(--font-size-meta)]">
                    {dir && <span className="text-[var(--color-muted)]">{dir}</span>}
                    <span className="text-[var(--color-primary)]">{base}</span>
                  </span>
                  <span className="block text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                    {STATUS_LABEL[file.status]}
                  </span>
                </span>
                {ext && (
                  <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1 font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                    {ext}
                  </span>
                )}
                <span
                  className={cn(
                    "shrink-0 font-code text-[length:var(--font-size-caption)] tabular-nums",
                  )}
                >
                  <span className="text-[var(--color-add)]">+{file.additions}</span>{" "}
                  <span className="text-[var(--color-del)]">−{file.deletions}</span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
