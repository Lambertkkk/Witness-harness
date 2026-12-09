import { AlertCircle, RotateCw } from "lucide-react";
import type { ErrorNode } from "../../types/harness";
import { Button } from "../../ui/primitives/Button";
import { Panel, PanelBody, PanelHeader, PanelFooter } from "../../ui/composites/Panel";
import { Text } from "../../ui/primitives/Text";

/**
 * An error is the same material as everything else — only its border and its
 * label change. It used to paint itself the canvas colour with its own radius
 * and its own 12px padding, so an error visibly fell out of the block
 * language. `Panel tone="danger"` keeps the geometry and swaps the tone.
 */
export function ErrorCard({
  node,
  onRetry,
}: {
  node: ErrorNode;
  onRetry?: () => void;
}) {
  return (
    <Panel tone="danger" className="my-2">
      <PanelHeader tone="danger" icon={AlertCircle} title={node.message} />
      {node.advice && (
        <PanelBody className="py-2.5">
          <Text as="p" size="meta" tone="secondary">
            {node.advice}
          </Text>
        </PanelBody>
      )}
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
