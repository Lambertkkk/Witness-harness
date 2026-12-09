import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "../../lib/cn";

/**
 * L1 Button — one shape, six intents.
 *
 * Every button in the product comes from here, so a primary action is the same
 * accent fill, the same height and the same focus ring whether it sits in the
 * composer, the approval card or a dialog footer.
 *
 * Hover changes background and border only — never scale, never shadow, never
 * a colour that is not already a token.
 */

const button = cva(
  "focus-ring inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors duration-[var(--dur-fast)] disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "bg-[var(--color-accent)] text-[var(--color-base)] hover:brightness-110 active:brightness-95",
        secondary:
          "border border-[var(--color-line-strong)] bg-[var(--color-elevated)] text-[var(--color-primary)] hover:bg-[var(--color-hover)]",
        ghost:
          "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]",
        subtle:
          "bg-[var(--color-accent-soft)] text-[var(--color-accent)] hover:brightness-110",
        outline:
          "border border-[var(--color-line)] bg-transparent text-[var(--color-secondary)] hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]",
        danger:
          "border border-[var(--color-danger)]/40 bg-transparent text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10",
      },
      size: {
        xs: "h-6 rounded-[var(--radius-chip)] px-2 text-[length:var(--font-size-group)]",
        sm: "h-7 rounded-[var(--radius-control)] px-2.5 text-[length:var(--font-size-meta)]",
        md: "h-8 rounded-[var(--radius-control)] px-3 text-[length:var(--font-size-body)]",
        lg: "h-9 rounded-[var(--radius-control)] px-4 text-[length:var(--font-size-body)]",
        icon: "h-7 w-7 rounded-[var(--radius-control)]",
        iconSm: "h-6 w-6 rounded-[var(--radius-chip)]",
      },
    },
    defaultVariants: { variant: "ghost", size: "sm" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof button> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, type, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : type ?? "button"}
        className={cn(button({ variant, size }), className)}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";
