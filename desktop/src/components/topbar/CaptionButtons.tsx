import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";

/**
 * Self-drawn Windows caption buttons (frameless window). Rendered at
 * the top-right of whichever column touches the window edge (TopBar
 * when the dock is closed, the dock head when open) so their colors
 * always follow the active theme — the OS titleBarOverlay painted a
 * visible seam patch on every non-default theme.
 */
export function CaptionButtons() {
  const controls = window.witness?.windowControls;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!controls) return;
    let alive = true;
    void controls
      .isMaximized()
      .then((v) => {
        if (alive) setMaximized(v);
      })
      .catch(() => undefined);
    const off = controls.onMaximizeChange?.(setMaximized);
    return () => {
      alive = false;
      off?.();
    };
  }, [controls]);

  if (!controls) return null;
  const btn =
    "grid h-11 w-11 place-items-center text-[var(--color-secondary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]";
  return (
    <div className="no-drag flex shrink-0 items-stretch" aria-label="窗口控制">
      <button
        type="button"
        aria-label="最小化"
        title="最小化"
        className={btn}
        onClick={() => void controls.minimize()}
      >
        <Minus size={16} strokeWidth={1.5} />
      </button>
      <button
        type="button"
        aria-label={maximized ? "还原" : "最大化"}
        title={maximized ? "还原" : "最大化"}
        className={btn}
        onClick={() =>
          void controls
            .toggleMaximize()
            .then(setMaximized)
            .catch(() => undefined)
        }
      >
        {maximized ? <Copy size={13} strokeWidth={1.5} /> : <Square size={12} strokeWidth={1.5} />}
      </button>
      <button
        type="button"
        aria-label="关闭"
        title="关闭"
        className="caption-btn-close grid h-11 w-11 place-items-center text-[var(--color-secondary)] transition-colors duration-[var(--dur-fast)]"
        onClick={() => void controls.close()}
      >
        <X size={16} strokeWidth={1.5} />
      </button>
    </div>
  );
}
