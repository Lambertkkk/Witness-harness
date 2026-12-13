import { CheckCircle2, Circle, LoaderCircle, ListTodo } from "lucide-react";
import { useHarness } from "../../state/store";
import { EmptyState } from "../../ui/composites/EmptyState";
import { cn } from "../../lib/cn";
import { todoKeys } from "../../lib/format";

/** Current turn's todo list (live from the agent's todo_write tool). */
export function ProgressPanel() {
  const { state } = useHarness();
  const todos = state.todos;
  const done = todos.filter((t) => t.status === "completed").length;
  const todoKeyList = todoKeys(todos);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-start gap-2 px-3 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-[length:var(--font-size-section)] font-medium leading-tight text-[var(--color-primary)]">
            进度
          </p>
          <p className="m-0 mt-0.5 truncate text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            {todos.length ? `${done}/${todos.length} 已完成` : "跟踪较长任务的进度"}
          </p>
        </div>
        <ListTodo size={16} strokeWidth={1.5} className="mt-1 shrink-0 text-[var(--color-muted)]" aria-hidden />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {todos.length === 0 ? (
          <EmptyState
            icon={ListTodo}
            text="长任务的进度会出现在这里。让 AI 拆解一个多步骤任务（如「分三步完成…」）即可看到清单实时更新。"
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-1.5">
            {todos.map((todo, i) => {
              const status = todo.status;
              return (
                <li
                  key={todoKeyList[i]}
                  className="flex items-start gap-2 rounded-[var(--radius-chip)] px-2 py-1.5 transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
                >
                  {status === "completed" ? (
                    <CheckCircle2 size={15} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--color-success)]" aria-hidden />
                  ) : status === "in_progress" ? (
                    <LoaderCircle size={15} strokeWidth={1.5} className="mt-0.5 shrink-0 animate-spin text-[var(--color-accent)]" aria-hidden />
                  ) : (
                    <Circle size={15} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--color-muted)]" aria-hidden />
                  )}
                  <span
                    className={cn(
                      "min-w-0 flex-1 whitespace-pre-wrap break-words text-[length:var(--font-size-meta)] leading-relaxed",
                      status === "completed"
                        ? "text-[var(--color-muted)] line-through"
                        : status === "in_progress"
                          ? "text-[var(--color-primary)]"
                          : "text-[var(--color-secondary)]",
                    )}
                  >
                    {todo.content}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
