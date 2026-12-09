import { useMemo } from "react";
import { parseInline, parseMarkdown, type MdBlock } from "../../lib/markdown";
import type { AssistantNode } from "../../types/harness";
import { InlineCode } from "../../ui/composites/FileChip";
import { CodeBlock } from "./CodeBlock";
import { MessageActions } from "./MessageActions";

/** Inline spans: `code`, **bold**, and plain runs. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((span, k) =>
        span.kind === "code" ? (
          <InlineCode key={k}>{span.value}</InlineCode>
        ) : span.kind === "bold" ? (
          <strong key={k} className="font-semibold">
            {span.value}
          </strong>
        ) : (
          <span key={k}>{span.value}</span>
        ),
      )}
    </>
  );
}

function MdPiece({ block }: { block: MdBlock }) {
  switch (block.kind) {
    case "code":
      return <CodeBlock lang={block.lang} code={block.code} />;

    case "heading": {
      // Body text is section (15px), so headings step above it: the two
      // top levels take welcome, third takes section, deeper stay body.
      const size =
        block.level <= 2
          ? "text-[length:var(--font-size-welcome)]"
          : block.level === 3
            ? "text-[length:var(--font-size-section)]"
            : "text-[length:var(--font-size-body)]";
      return (
        <p className={`m-0 mb-2 mt-3 text-[var(--color-primary)] font-semibold ${size} first:mt-0`}>
          <Inline text={block.text} />
        </p>
      );
    }

    case "list":
      return (
        <ul className="m-0 mb-2 mr-0 ml-4 list-disc space-y-0.5 pl-1">
          {block.items.map((item, i) => (
            <li key={i} className="whitespace-pre-wrap break-words marker:text-[var(--color-muted)]">
              <Inline text={item} />
            </li>
          ))}
        </ul>
      );

    case "quote":
      return (
        <blockquote className="m-0 mb-2 border-l-2 border-[var(--color-line-strong)] pl-3 text-[var(--color-secondary)]">
          <p className="m-0 whitespace-pre-wrap break-words">
            <Inline text={block.text} />
          </p>
        </blockquote>
      );

    case "text":
      // Prose is split on blank lines only: a single newline is a soft wrap.
      return (
        <>
          {block.text.split(/\n{2,}/).map((para, j) => (
            <p
              key={j}
              className="m-0 mb-2 last:mb-0 whitespace-pre-wrap break-words"
            >
              <Inline text={para} />
            </p>
          ))}
        </>
      );
  }
}

export function AssistantMessage({
  node,
  onRetry,
  onBranch,
}: {
  node: AssistantNode;
  onRetry?: () => void;
  onBranch?: () => void;
}) {
  const blocks = useMemo(() => parseMarkdown(node.text), [node.text]);

  return (
    <div className="group/msg flex w-full max-w-3xl flex-col gap-0.5">
      {/* Assistant prose is bare text on the canvas — no card, no border.
          User messages keep the block skin; that asymmetry is the hierarchy. */}
      <div className="text-[length:var(--font-size-section)] leading-relaxed text-[var(--color-primary)]">
        {blocks.map((block, i) => (
          <MdPiece key={i} block={block} />
        ))}
        {node.streaming && (
          <span
            className="ml-0.5 inline-block h-[1em] w-[var(--indicator)] translate-y-[0.15em] animate-pulse bg-[var(--color-accent)] align-baseline"
            aria-hidden
          />
        )}
      </div>
      {!node.streaming && (
        <MessageActions text={node.text} onRetry={onRetry} onBranch={onBranch} at={node.at} />
      )}
    </div>
  );
}
