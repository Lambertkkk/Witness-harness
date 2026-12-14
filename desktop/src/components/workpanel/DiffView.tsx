import { useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { cn } from "../../lib/cn";
import { flattenDiff, parseUnifiedDiff, type FlatDiffRow } from "../../lib/diff";
import type { DiffFile } from "../../types/harness";

const ROW_HEIGHT = 20;
const OVERSCAN = 12;

/**
 * Side-by-side diff with virtualized rows.
 *
 * Long patches are the norm for agent edits, so only the visible window is
 * rendered; the spacer heights keep the scrollbar honest.
 */
export function DiffView({
  file,
  onAnnotateLine,
}: {
  file: DiffFile;
  onAnnotateLine?: (lineNo: number) => void;
}) {
  const rows = useMemo<FlatDiffRow[]>(() => {
    return flattenDiff(parseUnifiedDiff(file.patch));
  }, [file.patch]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(400);

  // Track the viewport height with a ResizeObserver (divs have no onResize).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewport(el.clientHeight || 400));
    ro.observe(el);
    setViewport(el.clientHeight || 400);
    return () => ro.disconnect();
  }, []);

  const total = rows.length * ROW_HEIGHT;
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewport / ROW_HEIGHT) + OVERSCAN * 2;
  const end = Math.min(rows.length, start + visibleCount);
  const slice = rows.slice(start, end);

  // Pinned hunk header: virtualization makes CSS sticky unusable
  // (rows live in an absolutely positioned slice), so when the
  // active hunk's header row has scrolled above the window, overlay
  // a copy pinned to the viewport top of the scroll content.
  // Key off the first VISIBLE row (not the overscan start): with
  // OVERSCAN=12 rows the pin otherwise appeared ~240px late.
  const firstVisible = Math.min(
    rows.length - 1,
    Math.max(0, Math.floor(scrollTop / ROW_HEIGHT)),
  );
  let activeHunk: { index: number; text: string } | null = null;
  for (let i = firstVisible; i >= 0; i--) {
    if (rows[i]!.kind === "hunk") {
      activeHunk = { index: i, text: rows[i]!.text };
      break;
    }
  }
  const pinnedHunk =
    activeHunk !== null && activeHunk.index < firstVisible ? activeHunk : null;

  if (!rows.length) {
    return (
      <p className="m-0 px-3 py-2 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
        {file.status === "deleted" ? "文件已删除" : "没有文本差异"}
      </p>
    );
  }

  return (
    <div
      ref={scrollRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className="max-h-[var(--menu-max-height)] overflow-auto"
      style={{ contain: "layout paint" }}
    >
      <div style={{ height: total, position: "relative" }}>
        <div
          style={{
            position: "absolute",
            top: start * ROW_HEIGHT,
            left: 0,
            right: 0,
          }}
        >
          {slice.map((row, i) => (
            <DiffRow key={diffRowKey(row, start + i)} row={row} onAnnotateLine={onAnnotateLine} />
          ))}
        </div>
        {pinnedHunk && (
          <div
            aria-hidden
            className="pointer-events-none flex items-center border-b border-[var(--color-line)] bg-[var(--color-elevated)] px-2 font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]"
            style={{
              position: "absolute",
              top: scrollTop,
              left: 0,
              right: 0,
              height: ROW_HEIGHT,
              zIndex: 5,
            }}
          >
            {pinnedHunk.text}
          </div>
        )}
      </div>
    </div>
  );
}

function diffRowKey(row: FlatDiffRow, fallbackIndex: number): string {
  if (row.kind === "hunk") return `hunk:${row.text}`;
  const no = row.oldNo ?? row.newNo;
  return no !== undefined ? `${row.kind}:${no}` : `row:${fallbackIndex}`;
}

function DiffRow({
  row,
  onAnnotateLine,
}: {
  row: FlatDiffRow;
  onAnnotateLine?: (lineNo: number) => void;
}) {
  if (row.kind === "hunk") {
    return (
      <div
        className="flex items-center bg-[var(--color-elevated)] px-2 font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]"
        style={{ height: ROW_HEIGHT }}
      >
        {row.text}
      </div>
    );
  }

  const isAdd = row.kind === "add";
  const isDel = row.kind === "del";

  const lineNo = row.newNo ?? row.oldNo;

  return (
    <div
      className={cn(
        "group relative grid items-center font-code text-[length:var(--code-font-size)]",
        isAdd && "bg-[var(--color-add-soft)]",
        isDel && "bg-[var(--color-del-soft)]",
      )}
      style={{
        height: ROW_HEIGHT,
        gridTemplateColumns: "3.2ch 3.2ch 1.4ch minmax(0,1fr)",
      }}
    >
      <span className="select-none pr-1 text-right tabular-nums text-[var(--color-muted)] opacity-50">
        {row.oldNo ?? ""}
      </span>
      <span className="select-none pr-1.5 text-right tabular-nums text-[var(--color-muted)] opacity-50">
        {row.newNo ?? ""}
      </span>
      <span
        className={cn(
          "select-none",
          isAdd
            ? "text-[var(--color-add)]"
            : isDel
              ? "text-[var(--color-del)]"
              : "text-[var(--color-muted)]",
        )}
      >
        {isAdd ? "+" : isDel ? "−" : " "}
      </span>
      <span
        className={cn(
          "truncate pr-3",
          isAdd
            ? "text-[var(--color-add)]"
            : isDel
              ? "text-[var(--color-del)]"
              : "text-[var(--color-secondary)]",
        )}
      >
        {row.text || " "}
      </span>
      {onAnnotateLine && lineNo !== undefined && (
        <button
          type="button"
          aria-label={`在第 ${lineNo} 行添加批注`}
          title="添加行批注"
          onClick={() => onAnnotateLine(lineNo)}
          className="absolute right-1 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-[var(--radius-chip)] text-[var(--color-muted)] opacity-0 transition-opacity duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)] group-hover:opacity-100"
        >
          <Plus size={11} strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}

