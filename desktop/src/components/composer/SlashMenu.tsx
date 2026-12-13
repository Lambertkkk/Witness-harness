import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/cn";

const COMMANDS = [
  { name: "clear", hint: "清空当前对话流" },
  { name: "diff", hint: "刷新并打开变更面板" },
  { name: "terminal", hint: "打开终端面板" },
  { name: "plugins", hint: "打开插件面板" },
  { name: "mcp", hint: "打开 MCP 面板" },
  { name: "settings", hint: "打开设置" },
];

/** Slash command picker. */
export function SlashMenu({
  query,
  onPick,
  onClose,
}: {
  query: string;
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const matches = useMemo(() => {
    const q = query.toLowerCase();
    return (q ? COMMANDS.filter((c) => c.name.includes(q)) : COMMANDS).slice(0, 7);
  }, [query]);

  useEffect(() => setIndex(0), [query]);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setIndex((i) => (matches.length ? (i + 1) % matches.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setIndex((i) => (matches.length ? (i - 1 + matches.length) % matches.length : 0));
      } else if (e.key === "Enter" || e.key === "Tab") {
        if (!matches.length) return;
        e.preventDefault();
        e.stopPropagation();
        onPick(matches[Math.min(index, matches.length - 1)]!.name);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [matches, index, onPick, onClose]);

  if (!matches.length) {
    return (
      <div
        ref={rootRef}
        className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-2 text-[length:var(--font-size-meta)] text-[var(--color-muted)]"
      >
        没有匹配的命令
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      role="listbox"
      aria-label="命令"
      className="absolute bottom-full left-0 z-20 mb-1 w-full overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-1 shadow-[var(--shadow-menu)]"
    >
      {matches.map((c, i) => (
        <button
          key={c.name}
          type="button"
          role="option"
          aria-selected={i === index}
          onMouseEnter={() => setIndex(i)}
          onClick={() => onPick(c.name)}
          className={cn(
            "flex w-full items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1 text-left",
            i === index ? "bg-[var(--color-hover)]" : "",
          )}
        >
          <span className="font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)]">
            /{c.name}
          </span>
          <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            {c.hint}
          </span>
        </button>
      ))}
    </div>
  );
}

