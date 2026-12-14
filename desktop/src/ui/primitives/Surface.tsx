import { useEffect, useRef } from "react";
import { cn } from "../../lib/cn";

/**
 * ============================================================================
 * L1 Surface — the grid constitution, as a primitive.
 *
 * A column is exactly three segments and the COLUMN owns the background:
 *
 *   <Surface surface="canvas">
 *     <SurfaceHead/>   fixed  var(--col-head-height)
 *     <SurfaceBody/>   flex:1  — the only scroll container
 *     <SurfaceFoot/>   fixed  var(--col-foot-height)
 *   </Surface>
 *
 * Rules enforced here so no component can drift:
 *
 *  1. Background lives on the column. Segments are transparent, so a vertical
 *     scan down any column reads one hex.
 *  2. Heads are equal height in every column and so are feet, so the
 *     bands align across the window (head dividers removed on request).
 *  3. Forbidden is a segment that CHANGES ITS BACKGROUND to separate itself.
 *     Lines align; colour bands cut the screen into stripes.
 * ============================================================================
 */

export type SurfaceTone = "sidebar" | "canvas" | "dock";

export function Surface({
  surface,
  width,
  className,
  children,
}: {
  /** Which column surface this rail owns. */
  surface: SurfaceTone;
  /** Fixed width for a rail; omit for the flexible centre column. */
  width?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-surface={surface}
      className={cn("flex min-h-0 flex-col overflow-hidden", className)}
      style={{
        width,
        background: `var(--color-${surface})`,
        flex: width ? "0 0 auto" : "1 1 0%",
      }}
    >
      {children}
    </div>
  );
}

/** Fixed-height head. Transparent; no bottom divider by default — the
 *  full-width line under the heads read as noise across the window. */
export function SurfaceHead({
  className,
  children,
  divider = false,
}: {
  className?: string;
  children: React.ReactNode;
  /** Turn off only when the body itself draws the first divider. */
  divider?: boolean;
}) {
  return (
    <div
      className={cn(
        "col-head flex shrink-0 items-center",
        divider && "border-b border-[var(--color-line)]",
        className,
      )}
      style={{ height: "var(--col-head-height)", background: "transparent" }}
    >
      {children}
    </div>
  );
}

/** The only scroll container in a column. Transparent. */
export function SurfaceBody({
  className,
  children,
  innerRef,
  onScroll,
  role,
  id,
  tabIndex,
  "aria-labelledby": ariaLabelledBy,
}: {
  className?: string;
  children: React.ReactNode;
  innerRef?: React.Ref<HTMLDivElement>;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  role?: string;
  id?: string;
  tabIndex?: number;
  "aria-labelledby"?: string;
}) {
  return (
    <div
      ref={innerRef}
      onScroll={onScroll}
      role={role}
      id={id}
      tabIndex={tabIndex}
      aria-labelledby={ariaLabelledBy}
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
      style={{ background: "transparent" }}
    >
      {children}
    </div>
  );
}

/** Fixed-height foot. Transparent; no top divider by default (same
 *  reasoning as the head: the line read as noise). */
export function SurfaceFoot({
  className,
  children,
  divider = false,
}: {
  className?: string;
  children: React.ReactNode;
  divider?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center",
        divider && "border-t border-[var(--color-line)]",
        className,
      )}
      style={{ height: "var(--col-foot-height)", background: "transparent" }}
    >
      {children}
    </div>
  );
}

/**
 * The full-height 1px gutter between two columns.
 *
 * Draggable when `onResize` is supplied. It is a border, not a background
 * band: it spans the entire window height, which is what makes the three
 * columns read as one aligned grid.
 */
export function Gutter({
  onResize,
  onReset,
  ariaLabel = "调整面板宽度",
}: {
  /** Incremental drag delta (pixels since the last move event). */
  onResize?: (deltaX: number) => void;
  /** Double-click / Home restores the column's default width. */
  onReset?: () => void;
  ariaLabel?: string;
}) {
  // Active-drag cleanup so unmount mid-drag cannot leak window
  // pointer listeners (same pattern as the App terminal drag).
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    [],
  );
  if (!onResize) {
    return (
      <span
        aria-hidden
        className="shrink-0 self-stretch bg-[var(--color-line)]"
        style={{ width: 1 }}
      />
    );
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      tabIndex={0}
      className="group relative shrink-0 cursor-col-resize self-stretch bg-[var(--color-line)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-line-strong)] focus-visible:bg-[var(--color-line-strong)]"
      style={{ width: 1 }}
      onPointerDown={(e) => {
        e.preventDefault();
        dragCleanupRef.current?.();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* capture unavailable — window listeners still work */
        }
        let lastX = e.clientX;
        const resize = onResize;
        function move(ev: PointerEvent) {
          if (ev.buttons === 0) {
            up();
            return;
          }
          const dx = ev.clientX - lastX;
          lastX = ev.clientX;
          if (dx !== 0 && resize) resize(dx);
        }
        function up() {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", up);
          if (dragCleanupRef.current === up) dragCleanupRef.current = null;
        }
        dragCleanupRef.current = up;
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
      }}
      onDoubleClick={() => onReset?.()}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          onResize(-8);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          onResize(8);
        } else if (e.key === "Home") {
          e.preventDefault();
          onReset?.();
        }
      }}
    >
      {/* widen the hit area without widening the visible line */}
      <span className="absolute inset-y-0 -left-1.5 -right-1.5 block" />
    </div>
  );
}
