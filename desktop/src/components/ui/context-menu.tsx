import * as ContextPrimitive from "@radix-ui/react-context-menu";
import * as React from "react";
import { cn } from "../../lib/cn";

export const ContextMenu = ContextPrimitive.Root;
export const ContextMenuTrigger = ContextPrimitive.Trigger;

export const ContextMenuContent = React.forwardRef<
  React.ElementRef<typeof ContextPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof ContextPrimitive.Content>
>(({ className, ...props }, ref) => (
  <ContextPrimitive.Portal>
    <ContextPrimitive.Content
      ref={ref}
      className={cn(
        "z-50 min-w-[var(--popover-min)] overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-line-strong)]",
        "bg-[var(--color-elevated)] p-1 shadow-[var(--shadow-menu)]",
        className,
      )}
      {...props}
    />
  </ContextPrimitive.Portal>
));
ContextMenuContent.displayName = "ContextMenuContent";

export const ContextMenuItem = React.forwardRef<
  React.ElementRef<typeof ContextPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ContextPrimitive.Item> & { danger?: boolean }
>(({ className, danger, ...props }, ref) => (
  <ContextPrimitive.Item
    ref={ref}
    className={cn(
      "flex cursor-default select-none items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1.5 text-[length:var(--font-size-meta)] outline-none",
      "text-[var(--color-primary)] data-[highlighted]:bg-[var(--color-hover)]",
      danger && "text-[var(--color-danger)]",
      className,
    )}
    {...props}
  />
));
ContextMenuItem.displayName = "ContextMenuItem";

export const ContextMenuSub = ContextPrimitive.Sub;

export const ContextMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof ContextPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof ContextPrimitive.SubTrigger>
>(({ className, children, ...props }, ref) => (
  <ContextPrimitive.SubTrigger
    ref={ref}
    className={cn(
      "flex cursor-default select-none items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1.5 text-[length:var(--font-size-meta)] outline-none data-[highlighted]:bg-[var(--color-hover)] data-[state=open]:bg-[var(--color-hover)]",
      className,
    )}
    {...props}
  >
    {children}
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden className="ml-auto">
      <path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </ContextPrimitive.SubTrigger>
));
ContextMenuSubTrigger.displayName = "ContextMenuSubTrigger";

export const ContextMenuSubContent = React.forwardRef<
  React.ElementRef<typeof ContextPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof ContextPrimitive.SubContent>
>(({ className, sideOffset = 2, ...props }, ref) => (
  <ContextPrimitive.SubContent
    ref={ref}
    sideOffset={sideOffset}
    className={cn(
      "z-50 min-w-[var(--popover-min)] overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-1 shadow-[var(--shadow-menu)]",
      className,
    )}
    {...props}
  />
));
ContextMenuSubContent.displayName = "ContextMenuSubContent";

export const ContextMenuSeparator = React.forwardRef<
  React.ElementRef<typeof ContextPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof ContextPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <ContextPrimitive.Separator
    ref={ref}
    className={cn("my-1 h-px bg-[var(--color-line)]", className)}
    {...props}
  />
));
ContextMenuSeparator.displayName = "ContextMenuSeparator";

