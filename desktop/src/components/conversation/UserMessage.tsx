import type { UserNode } from "../../types/harness";
import { Block } from "../layout/Block";
import { FileRefChip } from "./FileRefChip";
import { MessageActions } from "./MessageActions";

export function UserMessage({
  node,
  onRetry,
}: {
  node: UserNode;
  onRetry?: () => void;
}) {
  return (
    <div className="group/msg flex flex-col items-end gap-0.5">
      {/* Same Block skin as every other content type — no special card. */}
      <Block className="max-w-xl">
        <p className="m-0 whitespace-pre-wrap break-words text-[length:var(--font-size-prose)] leading-[var(--line-height-prose)] text-[var(--color-primary)]">
          {node.text}
        </p>
        {node.attachments.length > 0 && (
          <div className="mt-2 flex flex-wrap justify-end gap-1">
            {node.attachments.map((a) => (
              <FileRefChip key={a.path} path={a.path} kind={a.kind} />
            ))}
          </div>
        )}
      </Block>
      <MessageActions text={node.text} onRetry={onRetry} at={node.at} />
    </div>
  );
}
