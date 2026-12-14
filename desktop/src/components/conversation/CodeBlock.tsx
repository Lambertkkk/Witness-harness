import { ExternalLink, WrapText } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { highlightCode, type HighlightKind } from "../../lib/highlight";
import { Chip } from "../../ui/primitives/Chip";
import { Button } from "../../ui/primitives/Button";
import { Tip } from "../ui/tooltip";
import { Panel, PanelHeader } from "../../ui/composites/Panel";
import { CopyAction } from "../../ui/composites/ActionCluster";

/**
 * Fenced code as a Panel: the same 32px header, the same 1px divider and the
 * same shell as the tool row and the approval card — only the leading slot
 * becomes a language chip and the body becomes a line-numbered gutter.
 *
 * Syntax colouring is deliberately limited to five low-saturation tones
 * (keyword/string/number/comment/fn, from --code-* tokens) via the small
 * scanner in lib/highlight.ts, so it never reads like an IDE default theme
 * dropped into a neutral shell.
 */

const KIND_CLASS: Record<HighlightKind, string> = {
  plain: "text-[var(--color-secondary)]",
  keyword: "text-[var(--code-keyword)]",
  string: "text-[var(--code-string)]",
  number: "text-[var(--code-number)]",
  comment: "italic text-[var(--code-comment)]",
  fn: "text-[var(--code-fn)]",
};
export function CodeBlock({ lang, code }: { lang: string; code: string }) {
  // Prose-in-code-fence (lang text/empty) wraps by default: long
  // lines otherwise clip at the right edge with only an overlay
  // horizontal scrollbar as a clue. Real code keeps exact columns.
  const [wrap, setWrap] = useState(() => lang === "" || lang === "text");
  const lines = useMemo(() => highlightCode(code, lang), [code, lang]);
  const showGutter = lines.length > 1;

  return (
    <Panel className="my-2 w-full">
      <PanelHeader
        leading={<Chip tone="accent">{lang}</Chip>}
        actions={
          <>
            <Tip label={wrap ? "关闭自动换行" : "自动换行"}>
              <Button
                size="iconSm"
                variant="ghost"
                onClick={() => setWrap((w) => !w)}
                aria-label={wrap ? "关闭自动换行" : "开启自动换行"}
                aria-pressed={wrap}
                className={cn(wrap && "text-[var(--color-accent)]")}
              >
                <WrapText size={16} strokeWidth={1.5} />
              </Button>
            </Tip>
            <CopyAction text={code} label="复制代码" />
            <Tip label="在编辑器中打开">
              <Button size="iconSm" variant="ghost" aria-label="在编辑器中打开">
                <ExternalLink size={16} strokeWidth={1.5} />
              </Button>
            </Tip>
          </>
        }
      />

      {/* code area: 12/16 padding, 32px right-aligned gutter */}
      <div className="overflow-x-auto">
        <pre className="m-0 py-2.5 pl-4 pr-4">
          <code className="block font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)]">
            {lines.map((line, i) => (
              <span key={i} className="flex">
                {showGutter && (
                  <span
                    className="w-8 shrink-0 select-none pr-3 text-right text-[var(--color-muted)] opacity-45 tabular-nums"
                    aria-hidden
                  >
                    {i + 1}
                  </span>
                )}
                <span
                  className={cn(
                    "min-w-0 flex-1",
                    wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
                  )}
                >
                  {line.length
                    ? line.map((seg, j) => (
                        <span key={j} className={KIND_CLASS[seg.kind]}>
                          {seg.text}
                        </span>
                      ))
                    : " "}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </Panel>
  );
}
