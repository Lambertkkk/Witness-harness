import { PanelBottom, PanelRight, Plus, Terminal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Select as UiSelect } from "../ui/select";
import { DockHead } from "./DockHead";
import { useHarness } from "../../state/store";
import { resolveTheme, type ThemeName } from "../../ui/tokens";
import { cn } from "../../lib/cn";
import {
  getTerminalSnapshot,
  subscribeTerminalChunks,
} from "../../lib/terminalStore";
import { IconButton } from "../../ui/primitives/IconButton";

let xtermCssInjected = false;

const SHELLS = [
  { value: "", label: "自动" },
  { value: "pwsh.exe", label: "PowerShell 7" },
  { value: "powershell.exe", label: "PowerShell" },
  { value: "cmd.exe", label: "CMD" },
];

/**
 * Terminal surface.
 *
 * Renders the harness's mirrored bash output through xterm. The component owns
 * its xterm instance and writes whatever the external terminal store has
 * buffered for the active terminal; it never synthesizes output.
 */
export type TerminalPlacement = "dock" | "bottom";

export function TerminalPanel({
  placement = "dock",
  onPlacementChange,
  onCloseBottom,
}: {
  /** Where the shell currently hosts this panel (right dock or bottom bar). */
  placement?: TerminalPlacement;
  onPlacementChange?: (where: TerminalPlacement) => void;
  /** Present only in bottom placement: collapses the bottom bar. */
  onCloseBottom?: () => void;
} = {}) {
  const { state, dispatch, adapter } = useHarness();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ write: (d: string) => void; dispose: () => void } | null>(
    null,
  );
  const writtenRef = useRef(0);
  // Latest buffer mirror: chunks arriving while xterm loads async
  // must flush from the CURRENT buffer, not the effect-closure one.
  const bufferRef = useRef<string[]>([]);

  const [shell, setShell] = useState("");
  const terminalId = state.activeTerminalId;
  const terminalIds = state.terminalIds;
  // Output lives in the external terminal store; only this panel
  // re-renders when its terminal produces data (no app-wide dispatch).
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      terminalId ? subscribeTerminalChunks(terminalId, onStoreChange) : () => {},
    [terminalId],
  );
  // Atomic snapshot: chunks + dropped offset from the same version,
  // so the absolute-index math below can never pair a new chunk list
  // with a stale dropped count (torn read → duplicated rows).
  const snapshot = useSyncExternalStore(
    subscribe,
    () => getTerminalSnapshot(terminalId),
    () => getTerminalSnapshot(terminalId),
  );
  const buffer = snapshot.chunks;
  bufferRef.current = buffer;
  const theme = resolveTheme(state.theme as ThemeName);

  // Ask the adapter for a server-side PTY the first time the panel is opened.
  useEffect(() => {
    const maybe = adapter as { ensureTerminal?: () => void };
    maybe.ensureTerminal?.();
  }, [adapter]);

  // Keep the adapter's bash-mirror target on the visible tab.
  useEffect(() => {
    adapter.setActiveTerminal?.(terminalId);
  }, [adapter, terminalId]);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (!xtermCssInjected) {
        xtermCssInjected = true;
        // Load the stylesheet once; Vite handles the asset URL.
        await import("@xterm/xterm/css/xterm.css");
      }
      if (disposed || !hostRef.current) return;

      const readVar = (name: string, fallback: string) => {
        const v = getComputedStyle(document.documentElement)
          .getPropertyValue(name)
          .trim();
        return v || fallback;
      };

      const term = new Terminal({
        convertEol: true,
        cursorBlink: true,
        fontSize: parseFloat(readVar("--code-font-size", "12.5")) || 12.5,
        fontFamily: readVar(
          "--code-font-family",
          '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
        ),
        lineHeight: parseFloat(readVar("--code-line-height", "1.6")) || 1.6,
        // Theme comes from tokens.ts (the single source of truth), not literals.
        theme: {
          background: theme.background,
          foreground: theme.foreground,
          cursor: theme.accent,
          selectionBackground: theme.selection,
        },
        scrollback: 5000,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(hostRef.current);

      const safeFit = () => {
        // fit() writes the container size. Running it from a ResizeObserver
        // without guarding re-entrancy makes the observer fire forever and
        // locks the window; only fit when the box is actually measurable and
        // debounce to the next frame.
        const host = hostRef.current;
        if (!host || host.clientWidth < 8 || host.clientHeight < 8) return;
        try {
          fit.fit();
        } catch {
          /* host may be hidden */
        }
      };

      safeFit();

      term.onData((data) => {
        if (terminalId) adapter.terminalInput(terminalId, data);
      });

      let resizeRaf = 0;
      const onResize = () => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          const cols = term.cols;
          const rows = term.rows;
          safeFit();
          // Only tell the server when the grid really changed.
          if (terminalId && (cols !== term.cols || rows !== term.rows)) {
            adapter.terminalResize(terminalId, term.cols, term.rows);
          }
        });
      };
      const ro = new ResizeObserver(onResize);
      ro.observe(hostRef.current);

      termRef.current = {
        write: (d) => term.write(d),
        dispose: () => {
          if (resizeRaf) cancelAnimationFrame(resizeRaf);
          ro.disconnect();
          term.dispose();
        },
      };

      // Flush anything that arrived before xterm was ready (from the
      // live buffer mirror, not the mount-time snapshot). writtenRef
      // is an ABSOLUTE stream index (see append effect below).
      for (const chunk of bufferRef.current) term.write(chunk);
      writtenRef.current =
        getTerminalSnapshot(terminalId).dropped + bufferRef.current.length;
    })();

    return () => {
      disposed = true;
      termRef.current?.dispose();
      termRef.current = null;
      writtenRef.current = 0;
    };
    // Rebuild when the adapter, theme (incl. code font), or target
    // terminal changes — --code-font-family is applied to the root at
    // settings-change time, but xterm only reads it at construction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, state.theme, state.codeFont, terminalId]);

  // Append only the newly arrived chunks. Consumption is by
  // ABSOLUTE stream index: the retained window slides when the
  // 2000-chunk cap drops old chunks, and a relative index would
  // freeze at the cap with pending always empty (terminal output
  // permanently stops until remount).
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const dropped = snapshot.dropped;
    const start = writtenRef.current - dropped;
    const pending = start >= 0 ? buffer.slice(start) : buffer;
    if (pending.length) {
      for (const chunk of pending) term.write(chunk);
    }
    writtenRef.current = dropped + buffer.length;
  }, [snapshot, terminalId]);

  const statusText = !terminalId
    ? terminalIds.length === 0
      ? "未启动"
      : "等待命令"
    : buffer.length === 0
      ? "等待命令"
      : "已连接";

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-base)]">
      <DockHead
        meta={
          <span className="text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            {statusText}
          </span>
        }
        actions={
          <>
            <IconButton
              label="在底部打开"
              title="底部面板"
              icon={PanelBottom}
              iconSize="sm"
              active={placement === "bottom"}
              pressed={placement === "bottom"}
              onClick={() => onPlacementChange?.("bottom")}
            />
            <IconButton
              label="在右侧打开"
              title="右侧面板"
              icon={PanelRight}
              iconSize="sm"
              active={placement === "dock"}
              pressed={placement === "dock"}
              onClick={() => onPlacementChange?.("dock")}
            />
            {onCloseBottom && (
              <IconButton label="关闭底部终端" icon={X} iconSize="sm" onClick={onCloseBottom} />
            )}
            <IconButton
              label="新建终端"
              icon={Plus}
              iconSize="sm"
              onClick={() => {
                void adapter.createTerminal?.(shell || undefined);
              }}
            />
            <UiSelect
              className="h-6"
              value={SHELLS.find((s) => s.value === shell)?.label ?? "自动"}
              options={SHELLS.map((s) => s.label)}
              ariaLabel="终端 Shell"
              onChange={(label) => {
                const v = SHELLS.find((s) => s.label === label)?.value ?? "";
                setShell(v);
                adapter.restartTerminal?.(v || undefined, terminalId ?? undefined);
              }}
            />
          </>
        }
      />
      {terminalIds.length > 0 && (
        <div
          role="tablist"
          aria-label="终端标签"
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--color-line)] px-2 py-1.5"
        >
          {terminalIds.map((id, i) => {
            const active = id === terminalId;
            return (
              <span
                key={id}
                className={cn(
                  "flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-pill)] border pl-2 pr-1 text-[length:var(--font-size-caption)] transition-colors duration-[var(--dur-fast)]",
                  active
                    ? "border-[var(--color-line-strong)] bg-[var(--color-hover)] font-medium text-[var(--color-primary)]"
                    : "border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-secondary)]",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => dispatch({ type: "terminal_activated", terminalId: id })}
                  className="flex items-center gap-1.5"
                >
                  <Terminal size={11} strokeWidth={1.5} aria-hidden />
                  终端 {i + 1}
                </button>
                <button
                  type="button"
                  aria-label={`关闭终端 ${i + 1}`}
                  title="关闭终端"
                  onClick={() => adapter.closeTerminal?.(id)}
                  className="grid h-4 w-4 place-items-center rounded-full transition-colors hover:bg-[var(--color-active)] hover:text-[var(--color-danger)]"
                >
                  <X size={11} strokeWidth={1.5} />
                </button>
              </span>
            );
          })}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        {terminalIds.length === 0 ? (
          <div className="grid h-full place-items-center px-4 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            暂无终端，点击上方 + 新建
          </div>
        ) : (
          <div ref={hostRef} className="h-full w-full" />
        )}
      </div>
    </div>
  );
}

