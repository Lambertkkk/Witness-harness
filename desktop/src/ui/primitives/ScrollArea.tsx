import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";

/**
 * L1 ScrollArea — the one way content scrolls.
 *
 * Native scrolling (no custom JS scroller): the shared scrollbar styling in
 * globals.css keeps it invisible at rest and reveals a hairline on hover. What
 * this primitive adds is the edge cue — a short fade that only appears when
 * content actually overflows, so a short panel never shows a phantom gradient.
 *
 * The fade lives on the inner wrapper, not on the scroller, so the scrollbar
 * itself is never masked.
 */

type Fade = "none" | "top" | "bottom" | "both";

const FADE: Record<Fade, string> = {
  none: "",
  top: "fade-top",
  bottom: "fade-bottom",
  both: "fade-both",
};

export function ScrollArea({
  className,
  children,
  fade = "none",
  onScroll,
  innerRef,
  ...rest
}: {
  className?: string;
  children: React.ReactNode;
  fade?: Fade;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  innerRef?: React.Ref<HTMLDivElement>;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children" | "onScroll">) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const top = el.scrollTop > 1;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setEdge((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom },
    );
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const child = el.firstElementChild;
    if (child) ro.observe(child);
    return () => ro.disconnect();
  }, [measure]);

  const fadeClass =
    fade === "none"
      ? ""
      : fade === "both"
        ? FADE.both
        : fade === "top"
          ? edge.top
            ? FADE.top
            : ""
          : edge.bottom
            ? FADE.bottom
            : "";

  return (
    <div
      ref={(node) => {
        scrollerRef.current = node;
        if (typeof innerRef === "function") innerRef(node);
        else if (innerRef) innerRef.current = node;
      }}
      onScroll={(e) => {
        measure();
        onScroll?.(e);
      }}
      className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", className)}
      {...rest}
    >
      <div className={cn(fadeClass && "min-h-full", fadeClass)}>{children}</div>
    </div>
  );
}
