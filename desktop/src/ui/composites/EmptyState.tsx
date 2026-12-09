import type { LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import { Text } from "../primitives/Text";

/**
 * L2 EmptyState — the one shape for "there is nothing here yet".
 *
 * No card shell: an empty panel is mostly air, so it gets a soft icon
 * medallion, one muted line, and at most one quiet action. Drawing a
 * bordered block around nothing makes an absence look like furniture.
 */
export function EmptyState({
  icon: IconComponent,
  text,
  action,
  onAction,
  className,
}: {
  icon: LucideIcon;
  /** One sentence. No panel name — the panel is already visible. */
  text: string;
  action?: string;
  onAction?: () => void;
  className?: string;
}) {
  return (
    <div className={cn("flex h-full flex-col items-center justify-center gap-2 p-4 text-center", className)}>
      <span className="mb-1 grid h-10 w-10 place-items-center rounded-full border border-[var(--color-line)] bg-[var(--color-elevated)] text-[var(--color-muted)]">
        <Icon icon={IconComponent} size="lg" />
      </span>
      <Text as="p" size="meta" tone="secondary" className="m-0">
        {text}
      </Text>
      {action && onAction && (
        <Button variant="ghost" size="sm" onClick={onAction} className="mt-1">
          {action}
        </Button>
      )}
    </div>
  );
}
