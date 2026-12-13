import { ChevronRight, FileDiff, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import { Button } from "../../ui/primitives/Button";
import { IconButton } from "../../ui/primitives/IconButton";
import { cn } from "../../lib/cn";
import { useHarness } from "../../state/store";
import { EmptyState } from "../../ui/composites/EmptyState";
import { DiffView } from "./DiffView";
import { DockHead } from "./DockHead";

const STATUS_LABEL = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  unknown: "变更",
} as const;

const STATUS_BAR = {
  added: "bg-[var(--color-add)]",
  modified: "bg-[var(--color-warning)]",
  deleted: "bg-[var(--color-del)]",
  unknown: "bg-[var(--color-muted)]",
} as const;

/**
 * Changes panel: a flat hairline-divided file list (no per-file cards/shadows).
 * Row = status bar + chevron + path (directory muted, basename primary) +
 * status/+− stats. Expanding reveals the unified diff and the annotation
 * composer; line-level annotations start from the hover + on a diff row.
 */
export function ChangesPanel() {
  const { state, adapter, dispatch } = useHarness();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [lineTarget, setLineTarget] = useState<{ path: string; line: number } | null>(null);
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const files = session?.diff ?? [];
  const [open, setOpen] = useState<Set<string>>(new Set(files.map((f) => f.path)));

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

  const commitAnnotation = (path: string) => {
    const text = drafts[path];
    if (!text?.trim()) return;
    dispatch({
      type: "ui/add_annotation",
      path,
      text,
      ...(lineTarget?.path === path ? { line: lineTarget.line } : {}),
    });
    setDrafts((d) => ({ ...d, [path]: "" }));
    setLineTarget(null);
  };

  if (!files.length) {
    return (
      <div className="flex h-full flex-col">
        <PanelHead additions={0} deletions={0} count={0} onRefresh={() => adapter.refreshDiff()} />
        <div className="flex min-h-0 flex-1 flex-col">
          <EmptyState
            icon={FileDiff}
            text={state.connection === "open" ? "没有文件变更" : "本地服务未连接，连接恢复后将自动刷新变更"}
            action="重新检查"
            onAction={() => adapter.refreshDiff()}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PanelHead
        additions={additions}
        deletions={deletions}
        count={files.length}
        onRefresh={() => adapter.refreshDiff()}
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {files.map((file) => {
          const expanded = open.has(file.path);
          const slash = file.path.lastIndexOf("/");
          const dir = slash >= 0 ? file.path.slice(0, slash + 1) : "";
          const base = slash >= 0 ? file.path.slice(slash + 1) : file.path;
          const notes = state.annotations[file.path] ?? [];
          return (
            <div key={file.path} className="border-b border-[var(--color-line)]">
              <button
                type="button"
                onClick={() => toggle(file.path)}
                aria-expanded={expanded}
                className="relative flex w-full items-center gap-1.5 py-1.5 pl-3 pr-2.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
              >
                <span
                  aria-hidden
                  className={cn(
                    "absolute inset-y-1.5 left-0 w-[var(--indicator)] rounded-full",
                    STATUS_BAR[file.status],
                  )}
                />
                <ChevronRight
                  size={15}
                  strokeWidth={1.5}
                  className={cn(
                    "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
                    expanded && "rotate-90",
                  )}
                />
                <span className="min-w-0 flex-1 truncate font-code text-[length:var(--font-size-meta)]" title={file.path}>
                  {dir && <span className="text-[var(--color-muted)]">{dir}</span>}
                  <span className="text-[var(--color-primary)]">{base}</span>
                </span>
                {notes.length > 0 && (
                  <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1 font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                    {notes.length} 批注
                  </span>
                )}
                <span className="shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {STATUS_LABEL[file.status]}
                </span>
                <span className="shrink-0 font-code text-[length:var(--font-size-caption)] tabular-nums">
                  <span className="text-[var(--color-add)]">+{file.additions}</span>{" "}
                  <span className="text-[var(--color-del)]">−{file.deletions}</span>
                </span>
              </button>

              {expanded && (
                <div>
                  <DiffView
                    file={file}
                    onAnnotateLine={(line) => {
                      setLineTarget({ path: file.path, line });
                      document.getElementById(`annotation-input-${file.path}`)?.focus();
                    }}
                  />
                  <div className="border-t border-[var(--color-line)] px-2.5 py-2">
                    {notes.map((note, i) => (
                      <div
                        key={`${note.line ?? ""}:${note.text}:${i}`}
                        className="flex items-center gap-2 py-0.5"
                      >
                        {note.line !== undefined && (
                          <span className="shrink-0 rounded-[var(--radius-chip)] bg-[var(--color-hover)] px-1 font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]">
                            L{note.line}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
                          {note.text}
                        </span>
                        <IconButton
                          label="删除批注"
                          icon={X}
                          iconSize="sm"
                          onClick={() =>
                            dispatch({ type: "ui/remove_annotation", path: file.path, index: i })
                          }
                        />
                      </div>
                    ))}
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <input
                        id={`annotation-input-${file.path}`}
                        value={drafts[file.path] ?? ""}
                        onChange={(e) =>
                          setDrafts((d) => ({ ...d, [file.path]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === "Enter") commitAnnotation(file.path);
                        }}
                        placeholder={
                          lineTarget?.path === file.path
                            ? `批注（第 ${lineTarget.line} 行）`
                            : "为这个文件留一句批注，下一轮发送时带上"
                        }
                        aria-label="文件批注"
                        className="h-7 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-2 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!drafts[file.path]?.trim()}
                        onClick={() => commitAnnotation(file.path)}
                      >
                        添加
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PanelHead({
  additions,
  deletions,
  count,
  onRefresh,
}: {
  additions: number;
  deletions: number;
  count: number;
  onRefresh: () => void;
}) {
  return (
    <DockHead
      meta={
        <>
          <span className="font-code text-[length:var(--font-size-caption)] tabular-nums">
            <span className="text-[var(--color-add)]">+{additions}</span>{" "}
            <span className="text-[var(--color-del)]">−{deletions}</span>
          </span>
          <span className="text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            {count} 个文件
          </span>
        </>
      }
      actions={
        <IconButton label="重新检查变更" icon={RefreshCw} iconSize="sm" onClick={onRefresh} />
      }
    />
  );
}
