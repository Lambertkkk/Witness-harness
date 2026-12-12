import { ArrowLeft, ArrowRight, Camera, ExternalLink, LoaderCircle, Lock, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { BrowserViewState } from "../../vite-env";

/**
 * Embedded browser panel. The page itself is a WebContentsView owned by
 * the Electron main process, glued to the viewport rect below via
 * bounds IPC; this component is only the chrome around it (toolbar +
 * address bar) plus the screenshot action. The model drives the same
 * view through browser_* tools (server -> adapter -> main); whether
 * model operations auto-open this panel is a user setting (default:
 * background, panel stays closed).
 */
export function BrowserPanel({ covered = false }: { covered?: boolean }) {
  const bridge = window.witness;
  // The native WebContentsView always paints above HTML, so any modal
  // overlay (settings dialog, command palette) that opens over the dock
  // would be visually covered by the page. While `covered` is true the
  // view is hidden via the bounds IPC's visible flag (bounds kept, so
  // un-covering restores instantly); the poll below honours the flag too.
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const sendBoundsRef = useRef<(() => void) | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [viewState, setViewState] = useState<BrowserViewState>({
    url: "",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
  });
  const [address, setAddress] = useState("");
  const editingRef = useRef(false);
  const [, setEditing] = useState(false);

  useEffect(() => {
    if (!bridge?.browserState) return;
    let alive = true;
    void bridge.browserState().then((s) => {
      if (!alive || !s) return;
      setViewState(s);
      if (!editingRef.current) setAddress(s.url);
    });
    const off = bridge.onBrowserState?.((s) => {
      setViewState(s);
      if (!editingRef.current) setAddress(s.url);
    });
    return () => {
      alive = false;
      off?.();
    };
    // bridge identity is stable for the window's lifetime
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the native view glued to the viewport rect. ResizeObserver
  // covers size changes; a short poll covers position-only shifts
  // (sidebar/dock layout changes move the rect without resizing it).
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !bridge?.browserSetBounds) return;
    let lastSent = "";
    const send = () => {
      const r = host.getBoundingClientRect();
      const bounds = {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
      const visible = !coveredRef.current;
      const key = JSON.stringify({ ...bounds, visible });
      if (key === lastSent) return;
      lastSent = key;
      bridge.browserSetBounds!(bounds, visible);
    };
    sendBoundsRef.current = send;
    send();
    const ro = new ResizeObserver(send);
    ro.observe(host);
    const interval = setInterval(send, 250);
    window.addEventListener("resize", send);
    return () => {
      sendBoundsRef.current = null;
      ro.disconnect();
      clearInterval(interval);
      window.removeEventListener("resize", send);
      bridge.browserSetBounds!({ x: 0, y: 0, width: 0, height: 0 }, false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Overlay opened/closed: push the new visibility immediately instead
  // of waiting for the next poll tick.
  useEffect(() => {
    sendBoundsRef.current?.();
  }, [covered]);

  const control = (op: string, args?: Record<string, unknown>) => {
    void bridge?.browserControl?.(op, args).catch(() => {});
  };

  const navigate = () => {
    const target = address.trim();
    if (!target) return;
    editingRef.current = false;
    setEditing(false);
    control("navigate", { url: target });
  };

  const screenshot = async () => {
    const result = (await bridge
      ?.browserControl?.("screenshot")
      .catch(() => undefined)) as { path?: string } | undefined;
    if (result?.path) {
      const name = result.path.split(/[\\/]/).at(-1) ?? result.path;
      toast.success(`截图已保存：${name}`);
    } else {
      toast.error("截图失败");
    }
  };

  const roundBtn =
    "grid h-7 w-7 shrink-0 place-items-center rounded-full text-[var(--color-secondary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)] disabled:pointer-events-none disabled:opacity-35";

  if (!bridge?.browserControl) {
    return (
      <div className="grid h-full place-items-center px-6 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
        内置浏览器仅在 Electron 桌面端可用
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-dock)]">
      {/* Chrome-style toolbar: round nav buttons + pill omnibox. */}
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-[var(--color-line)] px-1.5">
        <button
          type="button"
          aria-label="后退"
          title="后退"
          className={roundBtn}
          disabled={!viewState.canGoBack}
          onClick={() => control("back")}
        >
          <ArrowLeft size={15} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          aria-label="前进"
          title="前进"
          className={roundBtn}
          disabled={!viewState.canGoForward}
          onClick={() => control("forward")}
        >
          <ArrowRight size={15} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          aria-label={viewState.loading ? "停止加载" : "刷新"}
          title={viewState.loading ? "停止加载" : "刷新"}
          className={roundBtn}
          onClick={() => control(viewState.loading ? "stop" : "reload")}
        >
          {viewState.loading ? (
            <LoaderCircle size={14} strokeWidth={1.5} className="animate-spin" />
          ) : (
            <RotateCw size={14} strokeWidth={1.5} />
          )}
        </button>
        <form
          className="relative min-w-0 flex-1 px-1"
          onSubmit={(e) => {
            e.preventDefault();
            navigate();
          }}
        >
          <Lock
            size={11}
            strokeWidth={1.5}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]"
          />
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => {
              editingRef.current = true;
              setEditing(true);
              e.target.select();
            }}
            onBlur={() => {
              editingRef.current = false;
              setEditing(false);
              setAddress(viewState.url);
            }}
            placeholder="输入网址或搜索内容"
            aria-label="浏览器地址"
            spellCheck={false}
            className="h-7 w-full rounded-full border border-transparent bg-[var(--color-elevated)] pl-7 pr-7 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--color-line)] focus:border-[var(--color-line-strong)] focus:outline-none"
          />
          {viewState.loading && (
            <LoaderCircle
              size={13}
              strokeWidth={1.5}
              aria-hidden
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-[var(--color-muted)]"
            />
          )}
        </form>
        <button
          type="button"
          aria-label="截图并保存"
          title="截图并保存"
          className={roundBtn}
          onClick={() => void screenshot()}
        >
          <Camera size={15} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          aria-label="在系统浏览器打开"
          title="在系统浏览器打开"
          className={roundBtn}
          disabled={!viewState.url}
          onClick={() => void bridge.openExternal?.(viewState.url)}
        >
          <ExternalLink size={15} strokeWidth={1.5} />
        </button>
      </div>
      <div ref={hostRef} className="relative min-h-0 flex-1 bg-[var(--color-base)]">
        {!viewState.url && !viewState.loading && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center px-6 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            输入网址开始浏览，页面会显示在这里
          </div>
        )}
      </div>
    </div>
  );
}
