import { ChevronRight, FileDiff } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/cn";
import { useHarness } from "../../state/store";
import { EmptyState } from "../ui/empty-state";
import { DiffView } from "./DiffView";

const STATUS_LABEL = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  unknown: "变更",
} as const;

export function ChangesPanel() {
  const { state, adapter } = useHarness();
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const files = session?.diff ?? [];
  const [open, setOpen] = useState<Set<string>>(new Set(files.map((f) => f.path)));

  if (!files.length) {
    return (
      <EmptyState
        icon={FileDiff}
        text="没有文件变更"
        action="重新检查"
        onAction={() => adapter.refreshDiff()}
      />
    );
  }

  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);

  const toggle = (path: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-[var(--color-line)] px-2.5 font-code text-[length:var(--font-size-caption)]">
        <span className="text-[var(--color-add)]">+{additions}</span>
        <span className="text-[var(--color-del)]">−{deletions}</span>
        <span className="ml-auto text-[var(--color-muted)]">
          {files.length} 个文件
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {files.map((file) => {
          const expanded = open.has(file.path);
          return (
            <div
              key={file.path}
              className="mb-1.5 overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] shadow-[var(--shadow-card)]"
            >
              <button
                type="button"
                onClick={() => toggle(file.path)}
                aria-expanded={expanded}
                className="flex w-full items-center gap-1.5 border-b border-transparent bg-[var(--color-elevated)] px-2 py-1.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
              >
                <ChevronRight
                  size={16}
                  strokeWidth={1.5}
                  className={cn(
                    "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
                    expanded && "rotate-90",
                  )}
                />
                <span
                  className="min-w-0 flex-1 truncate font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)]"
                  title={file.path}
                >
                  {file.path}
                </span>
                <span className="shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {STATUS_LABEL[file.status]}
                </span>
                <span className="shrink-0 font-code text-[length:var(--font-size-caption)] tabular-nums">
                  <span className="text-[var(--color-add)]">+{file.additions}</span>{" "}
                  <span className="text-[var(--color-del)]">−{file.deletions}</span>
                </span>
              </button>

              {expanded && (
                <div className="border-t border-[var(--color-line)]">
                  <DiffView file={file} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
