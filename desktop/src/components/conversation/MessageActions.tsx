import { GitBranch, RotateCw } from "lucide-react";
import { formatTimestamp } from "../../lib/format";
import { ActionCluster, CopyAction } from "../../ui/composites/ActionCluster";

/**
 * Hover-revealed actions for a message. The reveal and the copy feedback come
 * from the L2 cluster, so a message's actions behave exactly like a code
 * block's: invisible at rest, present on hover and on keyboard focus.
 * The row pulls the following content up by 12px (-mb-3): at rest it is
 * mostly empty space, and uncapped it left a dead band between the
 * message text and whatever follows (activity rows, next turn).
 */
export function MessageActions({
  text,
  onRetry,
  onBranch,
  at,
  streaming = false,
}: {
  text: string;
  onRetry?: () => void;
  onBranch?: () => void;
  /** Message time, shown at rest like the reference UI's footer stamps. */
  at?: number;
  /** While streaming the row stays mounted (timestamp + reserved height)
   *  so settling doesn't insert a new line and shift everything below. */
  streaming?: boolean;
}) {
  const actions = [
    ...(onRetry ? [{ id: "retry", label: "重试", icon: RotateCw, onClick: onRetry }] : []),
    ...(onBranch
      ? [{ id: "branch", label: "从此处分叉", icon: GitBranch, onClick: onBranch }]
      : []),
  ];

  return (
    // `group` is what ActionCluster's reveal hangs off — the message root is a
    // *named* group (`group/msg`), which `group-hover:` does not match.
    <div className="group -mb-3 flex h-5 items-center gap-0.5">
      {at !== undefined && (
        <span className="mr-1 text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
          {formatTimestamp(at)}
        </span>
      )}
      {!streaming && <CopyAction text={text} label="复制消息" className="h-5 w-5" />}
      {!streaming && actions.length > 0 && <ActionCluster actions={actions} />}
    </div>
  );
}
