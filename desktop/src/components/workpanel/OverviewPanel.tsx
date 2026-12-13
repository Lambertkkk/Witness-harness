import {
  CheckCircle2,
  ChevronDown,
  Circle,
  FileText,
  Folder,
  LoaderCircle,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { basename, todoKeys } from "../../lib/format";
import { useHarness } from "../../state/store";

const STATUS_LABEL = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  unknown: "变更",
} as const;

/**
 * Overview: the dock's landing surface — one card of collapsible sections
 * (进度 / 交付物) so a long task's state is visible at a glance without
 * hunting through tabs. Section headers are large title + muted subtitle
 * rows with a trailing chevron; expanded bodies list compact rows.
 */
export function OverviewPanel({
  onOpenPreview,
  onShowDeliverables,
}: {
  onOpenPreview: (path: string) => void;
  onShowDeliverables: () => void;
}) {
  const { state } = useHarness();
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const todos = state.todos;
  const done = todos.filter((t) => t.status === "completed").length;
  const todoKeyList = todoKeys(todos);
  const files = session?.diff ?? [];
  const workspaceName = (session?.cwd ? basename(session.cwd) : "") || session?.project || "workspace";

  const [progressOpen, setProgressOpen] = useState(true);
  const [filesOpen, setFilesOpen] = useState(true);

  return (
    <div className="h-full overflow-y-auto p-2">
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-line)] bg-[var(--color-elevated)]">
        <Section
          title="进度"
          subtitle={
            todos.length ? `${done}/${todos.length} 已完成` : "跟踪较长任务的进度"
          }
          open={progressOpen}
          onToggle={() => setProgressOpen((v) => !v)}
        >
          {todos.length === 0 ? (
            <p className="m-0 px-3 pb-3 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
              暂无任务清单。让 AI 拆解一个多步骤任务后，进度会实时显示在这里。
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 px-1.5 pb-2">
              {todos.map((todo, i) => (
                <li key={todoKeyList[i]} className="flex items-start gap-2 px-1.5 py-1">
                  {todo.status === "completed" ? (
                    <CheckCircle2 size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--color-success)]" aria-hidden />
                  ) : todo.status === "in_progress" ? (
                    <LoaderCircle size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 animate-spin text-[var(--color-accent)]" aria-hidden />
                  ) : (
                    <Circle size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--color-muted)]" aria-hidden />
                  )}
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-[length:var(--font-size-meta)]",
                      todo.status === "completed"
                        ? "text-[var(--color-muted)] line-through"
                        : "text-[var(--color-secondary)]",
                    )}
                    title={todo.content}
                  >
                    {todo.content}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section
          title="交付物"
          subtitle={workspaceName}
          trailing={<Folder size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" aria-hidden />}
          open={filesOpen}
          onToggle={() => setFilesOpen((v) => !v)}
          divided
        >
          {files.length === 0 ? (
            <p className="m-0 px-3 pb-3 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
              暂无交付物。让 AI 写文件或改代码后，产出的文件会列在这里。
            </p>
          ) : (
            <>
              <ul className="m-0 flex list-none flex-col px-1.5 pb-1">
                {files.slice(0, 6).map((file) => {
                  const base = file.path.split("/").filter(Boolean).at(-1) ?? file.path;
                  return (
                    <li key={file.path}>
                      <button
                        type="button"
                        onClick={() => onOpenPreview(file.path)}
                        title={`${file.path}（在预览中打开）`}
                        className="flex w-full items-center gap-2 rounded-[var(--radius-chip)] px-1.5 py-1.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
                      >
                        <FileText size={15} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-[var(--color-primary)]">
                          {base}
                        </span>
                        <span className="shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                          {STATUS_LABEL[file.status]}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {files.length > 6 && (
                <button
                  type="button"
                  onClick={onShowDeliverables}
                  className="mx-1.5 mb-2 rounded-[var(--radius-chip)] px-1.5 py-1 text-left text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-secondary)]"
                >
                  查看全部 {files.length} 个交付物
                </button>
              )}
            </>
          )}
        </Section>
      </div>
    </div>
  );
}

function Section({
  title,
  subtitle,
  trailing,
  open,
  onToggle,
  divided = false,
  children,
}: {
  title: string;
  subtitle: string;
  trailing?: ReactNode;
  open: boolean;
  onToggle: () => void;
  divided?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={cn(divided && "border-t border-[var(--color-line)]")}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[length:var(--font-size-section)] font-medium leading-tight text-[var(--color-primary)]">
            {title}
          </span>
          <span className="mt-0.5 block truncate text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            {subtitle}
          </span>
        </span>
        {trailing}
        <ChevronDown
          size={16}
          strokeWidth={1.5}
          aria-hidden
          className={cn(
            "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            !open && "-rotate-90",
          )}
        />
      </button>
      {open && children}
    </section>
  );
}
