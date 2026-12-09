import { Brain, ChevronRight } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/cn";
import type { ReasoningNode } from "../../types/harness";

function summaryOf(text: string): string {
  const line = text.split("\n").find((l) => l.trim())?.trim() ?? "思考";
  return line.length > 72 ? line.slice(0, 72) + "…" : line;
}

/** Thinking is collapsed by default; the first line doubles as its summary. */
export function ReasoningBlock({ node }: { node: ReasoningNode }) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 rounded-[var(--radius-chip)] px-1 py-1 text-left transition-colors hover:bg-[var(--color-hover)]"
      >
        <ChevronRight
          size={11}
          className={cn(
            "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            open && "rotate-90",
          )}
        />
        <Brain size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" aria-hidden />
        <span className="shrink-0 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
          思考
        </span>
        {!open && (
          <span className="min-w-0 truncate text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            {summaryOf(node.text)}
          </span>
        )}
        {node.streaming && (
          <span className="ml-auto h-1 w-1 shrink-0 animate-pulse rounded-full bg-[var(--color-accent)]" />
        )}
      </button>

      {open && (
        <div className="mt-1 border-l border-[var(--color-line)] pl-3 text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-secondary)]">
          <p className="whitespace-pre-wrap break-words">{node.text}</p>
        </div>
      )}
    </div>
  );
}

