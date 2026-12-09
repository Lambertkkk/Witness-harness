import { AlertCircle, RotateCw } from "lucide-react";
import { useState } from "react";
import type { ErrorNode } from "../../types/harness";
import { Button } from "../../ui/primitives/Button";
import { Panel, PanelBody, PanelHeader, PanelFooter } from "../../ui/composites/Panel";
import { Text } from "../../ui/primitives/Text";
import { cn } from "../../lib/cn";

/**
 * An error is the same material as everything else — only its border and its
 * label change. The header carries a short fixed label; the full provider
 * message lives in the body, wrapped (never one clipped line), in code type
 * so request ids and model names stay readable. Long messages collapse to
 * two lines with an explicit 展开全文 toggle.
 */
export function ErrorCard({
  node,
  onRetry,
}: {
  node: ErrorNode;
  onRetry?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = node.message.length > 140;

  return (
    <Panel tone="danger" className="my-2">
      <PanelHeader tone="danger" icon={AlertCircle} title="请求失败" />
      <PanelBody className="py-2.5">
        <p
          className={cn(
            "m-0 whitespace-pre-wrap break-words font-code text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-primary)]",
            long && !expanded && "line-clamp-2",
          )}
        >
          {node.message}
        </p>
        {long && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="mt-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
          >
            {expanded ? "收起全文" : "展开全文"}
          </button>
        )}
        {node.advice && (
          <Text as="p" size="meta" tone="secondary" className="m-0 mt-1.5">
            {node.advice}
          </Text>
        )}
      </PanelBody>
      {node.retryable && onRetry && (
        <PanelFooter>
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RotateCw size={14} strokeWidth={1.5} />
            重试
          </Button>
        </PanelFooter>
      )}
    </Panel>
  );
}
