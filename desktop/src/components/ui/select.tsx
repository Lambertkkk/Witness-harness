import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import * as React from "react";
import { cn } from "../../lib/cn";

export function Select({
  value,
  options,
  onChange,
  className,
  ariaLabel,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={onChange}>
      <SelectPrimitive.Trigger
        aria-label={ariaLabel}
        className={cn(
          "flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--color-line)]",
          "bg-[var(--color-elevated)] px-2 text-[length:var(--font-size-meta)] text-[var(--color-primary)]",
          "transition-colors hover:border-[var(--color-line-strong)] focus:outline-none",
          className,
        )}
      >
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon>
          <ChevronDown size={11} className="opacity-60" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          className="z-50 min-w-[var(--popover-min)] overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-1 shadow-[var(--shadow-menu)]"
        >
          <SelectPrimitive.Viewport>
            {options.map((o) => (
              <SelectPrimitive.Item
                key={o}
                value={o}
                className={cn(
                  "relative flex cursor-default select-none items-center gap-2 rounded-[var(--radius-chip)] py-1.5 pl-6 pr-2",
                  "text-[length:var(--font-size-meta)] text-[var(--color-primary)] outline-none",
                  "data-[highlighted]:bg-[var(--color-hover)]",
                )}
              >
                <span className="absolute left-2 grid place-items-center">
                  <SelectPrimitive.ItemIndicator>
                    <Check size={11} />
                  </SelectPrimitive.ItemIndicator>
                </span>
                <SelectPrimitive.ItemText>{o}</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

