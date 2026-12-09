import { File, FolderOpen } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/cn";

/** @-mention picker: filters a file list, keyboard navigable. */
export function MentionMenu({
  query,
  files,
  onPick,
  onClose,
}: {
  query: string;
  files: string[];
  onPick: (file: string) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const matches = useMemo(() => {
    const q = query.toLowerCase();
    const list = q ? files.filter((f) => f.toLowerCase().includes(q)) : files;
    return list.slice(0, 8);
  }, [query, files]);

  useEffect(() => setIndex(0), [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
        onPick(matches[index]);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [matches, index, onPick, onClose]);

  if (!matches.length) {
    return (
      <div className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-2 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
        没有匹配的文件
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label="文件引用"
      className="absolute bottom-full left-0 z-20 mb-1 max-h-64 w-full overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-1 shadow-[var(--shadow-menu)]"
    >
      {matches.map((file, i) => (
        <button
          key={file}
          type="button"
          role="option"
          aria-selected={i === index}
          onMouseEnter={() => setIndex(i)}
          onClick={() => onPick(file)}
          className={cn(
            "flex w-full items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1 text-left font-code text-[length:var(--font-size-meta)]",
            i === index
              ? "bg-[var(--color-hover)] text-[var(--color-primary)]"
              : "text-[var(--color-secondary)]",
          )}
        >
          <File size={11} className="shrink-0 opacity-60" />
          <span className="truncate">{file}</span>
        </button>
      ))}
      <div className="mt-1 flex items-center gap-2 border-t border-[var(--color-line)] px-2 pt-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
        <FolderOpen size={9} />
        <span>Enter 选择 · Esc 取消</span>
      </div>
    </div>
  );
}

