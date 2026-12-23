import { memo, useMemo } from "react";
import { parseInline, parseMarkdown, type MdBlock } from "../../lib/markdown";
import { InlineCode } from "../../ui/composites/FileChip";
import { CodeBlock } from "./CodeBlock";

/** Inline spans: `code`, **bold**, *italic*, ~~strike~~, [links](https://…), plain runs.
 *  Memoized: during history replay every settled message re-renders
 *  on each new node arrival; re-parsing inline spans for all of them
 *  was the switch-session jank. */
const Inline = memo(function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((span, k) =>
        span.kind === "code" ? (
          <InlineCode key={k}>{span.value}</InlineCode>
        ) : span.kind === "bold" ? (
          <strong key={k} className="font-semibold">
            {span.value}
          </strong>
        ) : span.kind === "italic" ? (
          <em key={k}>{span.value}</em>
        ) : span.kind === "strike" ? (
          <s key={k} className="text-[var(--color-muted)]">
            {span.value}
          </s>
        ) : span.kind === "link" ? (
          <a
            key={k}
            href={span.href}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--color-accent)] underline underline-offset-2 transition-opacity hover:opacity-75"
          >
            {span.value}
          </a>
        ) : (
          <span key={k}>{span.value}</span>
        ),
      )}
    </>
  );
});

function alignClass(align: "left" | "center" | "right" | undefined): string {
  return align === "center" ? "text-center" : align === "right" ? "text-right" : "text-left";
}

const MdPiece = memo(function MdPiece({ block }: { block: MdBlock }) {
  switch (block.kind) {
    case "code":
      return <CodeBlock lang={block.lang} code={block.code} />;

    case "heading": {
      const size =
        block.level <= 2
          ? "text-[length:calc(var(--font-size-prose)*1.22)] leading-snug"
          : block.level === 3
            ? "text-[length:var(--font-size-prose)]"
            : "text-[length:var(--font-size-section)]";
      return (
        <p className={`m-0 mb-2.5 mt-5 text-[var(--color-primary)] font-semibold ${size} first:mt-0`}>
          <Inline text={block.text} />
        </p>
      );
    }

    case "list": {
      const items = block.items.map((item, i) => (
        <li key={i} className="whitespace-pre-wrap break-words pl-1.5 marker:text-[var(--color-muted)]">
          <Inline text={item} />
        </li>
      ));
      return block.ordered ? (
        <ol className="m-0 mb-3.5 ml-6 list-decimal space-y-1.5 [list-style-position:outside]">{items}</ol>
      ) : (
        <ul className="m-0 mb-3.5 ml-6 list-disc space-y-1.5 [list-style-position:outside]">{items}</ul>
      );
    }

    case "table":
      return (
        <div className="mb-2 overflow-x-auto rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)]">
          <table className="w-full border-collapse text-[length:var(--font-size-body)]">
            <thead>
              <tr>
                {block.headers.map((h, ci) => (
                  <th
                    key={ci}
                    className={`border-b border-[var(--color-line-strong)] bg-[var(--color-hover)] px-3 py-2 font-semibold text-[var(--color-primary)] ${alignClass(block.aligns[ci])}`}
                  >
                    <Inline text={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr
                  key={ri}
                  className="transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
                >
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className={`border-b border-[var(--color-line)] px-3 py-2 text-[var(--color-primary)] last:border-b-0 ${alignClass(block.aligns[ci])}`}
                    >
                      <Inline text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
      return (
        <>
          {block.text.split(/\n{2,}/).map((para, j) => (
            <p
              key={j}
              className="m-0 mb-3.5 last:mb-0 whitespace-pre-wrap break-words"
            >
              <Inline text={para} />
            </p>
          ))}
        </>
      );
  }
});

/** Shared markdown rendering for assistant messages and file previews. */
export function MarkdownView({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <>
      {blocks.map((block, i) => (
        <MdPiece key={i} block={block} />
      ))}
    </>
  );
}
