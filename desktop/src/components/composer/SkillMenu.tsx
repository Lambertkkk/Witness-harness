import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import type { SkillSummary } from "../../types/harness";

/** $-mention skill picker (explicit per-turn selection; Codex-style).
 *  Only enabled skills are offered — the panel toggle is the supply
 *  gate, this menu is the consumption choice. */
export function SkillMenu({
  query,
  skills,
  onPick,
  onClose,
}: {
  query: string;
  skills: SkillSummary[];
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const matches = useMemo(() => {
    const q = query.toLowerCase();
    const filtered = q
      ? skills.filter((s) => s.name.toLowerCase().includes(q))
      : skills;
    return filtered.slice(0, 7);
  }, [query, skills]);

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
        没有已启用的技能 — 在「插件」面板启用技能包后可用
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      role="listbox"
      aria-label="技能"
      className="absolute bottom-full left-0 z-20 mb-1 w-full overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-1 shadow-[var(--shadow-menu)]"
    >
      {matches.map((s, i) => (
        <button
          key={s.name}
          type="button"
          role="option"
          aria-selected={i === index}
          onMouseEnter={() => setIndex(i)}
          onClick={() => onPick(s.name)}
          className={cn(
            "flex w-full items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1 text-left",
            i === index ? "bg-[var(--color-hover)]" : "",
          )}
        >
          <span className="shrink-0 font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)]">
            ${s.name}
          </span>
          <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            {s.description}
          </span>
        </button>
      ))}
    </div>
  );
}
