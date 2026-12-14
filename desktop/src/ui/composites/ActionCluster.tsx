import { cn } from "../../lib/cn";
import { Button } from "../primitives/Button";
import { Icon, type IconSize } from "../primitives/Icon";
import { Check, Copy, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { copyText } from "../../lib/clipboard";

/**
 * L2 ActionCluster — icon actions that appear on hover and on keyboard focus.
 *
 * Message actions, code-block actions and row actions all need the same
 * reveal: invisible at rest, present the moment the pointer or the keyboard
 * reaches them. Writing it once keeps a row from being clickable in one panel
 * and inert in another.
 *
 * Every action carries a tooltip and an accessible name — an icon with no
 * label is not an action, it is a decoration.
 */

export interface ClusterAction {
  id: string;
  label: string;
  icon: LucideIcon;
  onClick?: () => void;
  /** Renders a pressed/toggled state (wrap, pin, follow…). */
  active?: boolean;
  disabled?: boolean;
}

export function ActionCluster({
  actions,
  reveal = "hover",
  size = "sm",
  className,
}: {
  actions: ClusterAction[];
  /** `hover` fades in on the parent; `always` keeps them visible. */
  reveal?: "hover" | "always";
  size?: "xs" | "sm";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-0.5",
        reveal === "hover" &&
          "opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100 focus-within:opacity-100",
        className,
      )}
    >
      {actions.map((action) => (
        <Button
          key={action.id}
          size="iconSm"
          variant="ghost"
          onClick={action.onClick}
          aria-label={action.label}
          title={action.label}
          aria-pressed={action.active}
          disabled={action.disabled}
          className={cn(action.active && "text-[var(--color-accent)]")}
        >
          <Icon icon={action.icon} size={size === "xs" ? "sm" : "md"} />
        </Button>
      ))}
    </div>
  );
}

/**
 * A copy action with its own success feedback — the shape used by messages,
 * code blocks and token values. The label swaps to a check for a moment and
 * nothing else moves.
 */
export function CopyAction({
  text,
  label = "复制",
  className,
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = async () => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1400);
    } else {
      toast.error("复制失败");
    }
  };

  return (
    <Button
      size="iconSm"
      variant="ghost"
      onClick={copy}
      aria-label={copied ? "已复制" : label}
      title={copied ? "已复制" : label}
      className={cn(copied && "text-[var(--color-success)]", className)}
    >
      <CopyGlyph copied={copied} />
    </Button>
  );
}

function CopyGlyph({ copied }: { copied: boolean }) {
  return copied ? <Check size={16} strokeWidth={1.5} /> : <Copy size={16} strokeWidth={1.5} />;
}

export type { IconSize };
