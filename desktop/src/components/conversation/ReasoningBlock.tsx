import { ChevronRight, Lightbulb, LoaderCircle } from "lucide-react";
import { memo, useState } from "react";
import { cn } from "../../lib/cn";
import { formatDuration } from "../../lib/format";
import type { ReasoningNode } from "../../types/harness";

/**
 * Thinking, in the reference client's shape: a single quiet header row
 * (lightbulb icon + 思考过程). While streaming, the latest lines preview under
 * the header; when done it collapses to the header alone until expanded.
 *
 * Inside an activity group (`compact`), the block shrinks to one line —
 * label + a one-line excerpt + duration — so a step's thinking reads as
 * a row in the card (version A) instead of a text wall; expanding shows
 * the full reasoning text.
 */
export const ReasoningBlock = memo(function ReasoningBlock({
  node,
  compact = false,
  durationMs,
}: {
  node: ReasoningNode;
  compact?: boolean;
  durationMs?: number;
}) {
  // Tri-state: null = automatic (preview while streaming, collapsed
  // when done; in compact mode always collapsed until clicked);
  // true/false = the user's explicit choice, which wins over the
  // streaming auto-preview. Previously `open || streaming` made the
  // header unclickable-in-effect mid-stream: the chevron toggled but
  // the body never hid, so it could not be collapsed.
  const [override, setOverride] = useState<boolean | null>(null);
  const effectiveOpen = override ?? (compact ? false : node.streaming);
  const showBody = effectiveOpen;

  const lines = node.text.split("\n").filter((l) => l.trim() !== "");
  // Full text while streaming (append-only): slicing the last lines
  // made the block visibly swap content every few tokens.
  const preview = node.text;
  // Compact one-liner: latest line while streaming, first line when done.
  const excerpt = node.streaming ? (lines.at(-1) ?? "") : (lines[0] ?? "");

  return (
    <div>
      <button
        type="button"
        onClick={() => setOverride(!effectiveOpen)}
        aria-expanded={effectiveOpen}
        className="flex w-full items-center gap-1.5 rounded-[var(--radius-chip)] px-1.5 py-1 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
      >
        <Lightbulb
          size={compact ? 13 : 14}
          strokeWidth={1.5}
          className="shrink-0 text-[var(--color-muted)]"
          aria-hidden
        />
        <span className="shrink-0 text-[length:var(--font-size-body)] font-medium text-[var(--color-secondary)]">
          思考过程
        </span>
        {compact && excerpt && (
          <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-[var(--color-muted)]">
            ：{excerpt}
          </span>
        )}
        <ChevronRight
          size={11}
          strokeWidth={1.5}
          className={cn(
            "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            effectiveOpen && "rotate-90",
          )}
        />
        {node.streaming && (
          <LoaderCircle
            size={13}
            strokeWidth={1.5}
            aria-hidden
            className="ml-auto shrink-0 animate-spin text-[var(--color-accent)]"
          />
        )}
        {!node.streaming && compact && durationMs !== undefined && durationMs > 0 && (
          <span className="shrink-0 text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
            {formatDuration(durationMs)}
          </span>
        )}
      </button>

      {showBody && (
        <div className="mb-1 ml-6 mt-0.5 text-[length:var(--font-size-body)] leading-relaxed text-[var(--color-secondary)]">
          <p className="m-0 whitespace-pre-wrap break-words">{preview}</p>
        </div>
      )}
    </div>
  );
});
