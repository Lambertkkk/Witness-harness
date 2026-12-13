import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "../lib/cn";
import { Dialog, DialogContent, HiddenDialogTitle } from "./ui/dialog";

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  group: string;
  run: () => void;
}

/**
 * ⌘K command palette.
 *
 * A non-blocking finder: it opens as a modal dialog (focus containment and Esc
 * come from the platform), and every entry runs a real handler.
 */
export function CommandPalette({
  open,
  onOpenChange,
  actions,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  actions: PaletteAction[];
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        (a.hint ?? "").toLowerCase().includes(q),
    );
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
    }
  }, [open]);

  useEffect(() => setIndex(0), [query]);

  // Actions can change under an open palette (theme/dock labels are
  // computed from state): clamp the highlight into the new results.
  useEffect(() => {
    if (index >= results.length) setIndex(Math.max(0, results.length - 1));
  }, [results, index]);

  const runAt = (i: number) => {
    const action = results[i];
    if (!action) return;
    onOpenChange(false);
    action.run();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[var(--palette-max)] p-0" hideClose aria-describedby={undefined}>
        <HiddenDialogTitle>命令面板</HiddenDialogTitle>

        <div className="flex items-center gap-2 border-b border-[var(--color-line)] px-3 py-2.5">
          <Search size={13} className="shrink-0 text-[var(--color-muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => (results.length ? (i + 1) % results.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) =>
                  results.length ? (i - 1 + results.length) % results.length : 0,
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                runAt(index);
              }
            }}
            placeholder="搜索命令、会话或设置"
            aria-label="命令搜索"
            className="w-full bg-transparent text-[length:var(--font-size-body)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:outline-none"
          />
        </div>

        <div className="max-h-[var(--menu-max-height)] overflow-y-auto p-1">
          {results.length === 0 ? (
            <p className="m-0 px-2 py-4 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
              没有匹配项
            </p>
          ) : (
            results.map((a, i) => (
              <button
                key={a.id}
                type="button"
                onMouseEnter={() => setIndex(i)}
                onClick={() => runAt(i)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1.5 text-left",
                  i === index
                    ? "bg-[var(--color-hover)] text-[var(--color-primary)]"
                    : "text-[var(--color-secondary)]",
                )}
              >
                <span className="text-[length:var(--font-size-meta)]">{a.label}</span>
                {a.hint && (
                  <span className="ml-auto font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                    {a.hint}
                  </span>
                )}
              </button>
            ))
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-[var(--color-line)] px-3 py-1.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          <span>↑↓ 选择</span>
          <span>Enter 执行</span>
          <span>Esc 关闭</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

