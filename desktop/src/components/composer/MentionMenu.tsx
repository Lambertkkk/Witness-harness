import { File, Folder } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import type { FileAttachment } from "../../types/harness";

/** @-mention picker: debounced async search, keyboard navigable. */
export function MentionMenu({
  query,
  onSearch,
  onPick,
  onClose,
}: {
  query: string;
  onSearch: (query: string) => Promise<FileAttachment[]>;
  onPick: (file: string) => void;
  onClose: () => void;
}) {
  const [results, setResults] = useState<FileAttachment[]>([]);
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // New query: drop stale results synchronously so Enter can't pick
  // a hit from the previous query during the debounce window.
  useEffect(() => {
    setIndex(0);
    setResults([]);
  }, [query]);

  // Outside-click dismissal (previously only Esc/select closed it).
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      void onSearch(query)
        .then((r) => {
          if (alive) setResults(r.slice(0, 8));
        })
        .catch(() => {
          if (alive) setResults([]);
        });
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, onSearch]);

  // Clamp against the CURRENT results: an async search can shrink
  // the list after `index` was set, and a bare results[index] read
  // would throw on Enter.
  const safeIndex = Math.min(index, Math.max(0, results.length - 1));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setIndex((i) => (results.length ? (i + 1) % results.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setIndex((i) => (results.length ? (i - 1 + results.length) % results.length : 0));
      } else if (e.key === "Enter" || e.key === "Tab") {
        if (!results.length) return;
        e.preventDefault();
        e.stopPropagation();
        onPick(results[Math.min(index, results.length - 1)]!.path);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [results, index, onPick, onClose]);

  if (!results.length) {
    return (
      <div
        ref={rootRef}
        className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-2 text-[length:var(--font-size-meta)] text-[var(--color-muted)]"
      >
        没有匹配的文件
      </div>
    );
  }

  return (
    <div
      ref={(el) => {
        listRef.current = el;
        rootRef.current = el;
      }}
      role="listbox"
      aria-label="文件引用"
      className="absolute bottom-full left-0 z-20 mb-1 max-h-64 w-full overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-1 shadow-[var(--shadow-menu)]"
    >
      {results.map((file, i) => (
        <button
          key={file.path}
          type="button"
          role="option"
          aria-selected={i === safeIndex}
          onMouseEnter={() => setIndex(i)}
          onClick={() => onPick(file.path)}
          className={cn(
            "flex w-full items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1 text-left font-code text-[length:var(--font-size-meta)]",
            i === safeIndex
              ? "bg-[var(--color-hover)] text-[var(--color-primary)]"
              : "text-[var(--color-secondary)]",
          )}
        >
          {file.kind === "folder" ? (
            <Folder size={11} className="shrink-0 opacity-60" />
          ) : (
            <File size={11} className="shrink-0 opacity-60" />
          )}
          <span className="truncate">{file.path}</span>
        </button>
      ))}
      <div className="mt-1 flex items-center gap-2 border-t border-[var(--color-line)] px-2 pt-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
        <span>Enter 选择 · Esc 取消</span>
      </div>
    </div>
  );
}
