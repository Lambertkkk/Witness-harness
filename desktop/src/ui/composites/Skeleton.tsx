import { cn } from "../../lib/cn";

/**
 * L2 Skeleton — a placeholder that keeps the layout from jumping.
 *
 * The pulse is the only animation in the product that is not a state change,
 * and it is deliberately slow and low-contrast: a placeholder must never look
 * like content that is arriving.
 */

/** One placeholder block. `1lh` heights track the font settings. */
export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cn(
        "animate-pulse rounded-[var(--radius-chip)] bg-[var(--color-elevated)]",
        className,
      )}
      {...props}
    />
  );
}

/** Conversation first paint: one short line, one long, one block. */
export function ConversationSkeleton() {
  return (
    <div className="flex flex-col gap-4 px-6 py-6" aria-hidden>
      <div className="ml-auto flex w-[var(--welcome-max)] flex-col gap-2">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
      </div>
      <div className="mx-auto flex w-full max-w-[var(--transcript-max)] flex-col gap-2">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-11/12" />
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="mt-1 h-16 w-full" />
      </div>
    </div>
  );
}

/** Sidebar first paint — one row per session, no text at all. */
export function SidebarSkeleton() {
  return (
    <div className="flex flex-col gap-1 px-2 py-2" aria-hidden>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-2 px-2 py-1.5">
          <Skeleton className="h-1.5 w-1.5 rounded-full" />
          <Skeleton className="h-3 flex-1" />
          <Skeleton className="h-3 w-8" />
        </div>
      ))}
    </div>
  );
}
