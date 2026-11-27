/**
 * Terminal event layer (ADR 0018).
 *
 * Windows specifics this handles:
 *  - Key auto-repeat / release filtering: node:readline emits `keypress` for
 *    both press and repeat. We debounce identical keys arriving within a few
 *    milliseconds so a held key never fires the handler twice.
 *  - Raw mode + cursor restore on ANY exit path (normal, Ctrl+C, uncaught
 *    exception, SIGTERM) so a crash never leaves the terminal broken.
 *  - No `clear()`: redraws are line-scoped, so scrollback is preserved and
 *    native drag-select keeps working.
 */
import { emitKeypressEvents } from "node:readline";
import type { Interface as RLInterface } from "node:readline";
import type { ReadStream, WriteStream } from "node:tty";

/** Keys the composer cares about, normalized across platforms. */
export type KeyName =
  | "enter"
  | "escape"
  | "backspace"
  | "tab"
  | "shift-tab"
  | "ctrl-o"
  | "ctrl-c"
  | "ctrl-d"
  | "up"
  | "down"
  | "left"
  | "right"
  | "char";

export type KeyEvent = {
  name: KeyName;
  /** Printable character(s) for name === "char". */
  text?: string;
};

const REPEAT_WINDOW_MS = 8;

/**
 * Normalize a node readline keypress into our small KeyEvent vocabulary.
 * Returns null for keys we deliberately ignore (function keys, home/end...).
 */
export function normalizeKey(
  str: string | undefined,
  key: {
    name?: string;
    ctrl?: boolean;
    shift?: boolean;
    sequence?: string;
  },
): KeyEvent | null {
  if (!key) return null;
  if (key.ctrl) {
    switch (key.name) {
      case "o":
        return { name: "ctrl-o" };
      case "c":
        return { name: "ctrl-c" };
      case "d":
        return { name: "ctrl-d" };
      default:
        return null; // ignore other control chords
    }
  }
  if (key.name === "tab" && key.shift) return { name: "shift-tab" };
  switch (key.name) {
    case "return":
    case "enter":
      return { name: "enter" };
    case "escape":
      return { name: "escape" };
    case "backspace":
      return { name: "backspace" };
    case "tab":
      return { name: "tab" };
    case "up":
      return { name: "up" };
    case "down":
      return { name: "down" };
    case "left":
      return { name: "left" };
    case "right":
      return { name: "right" };
    default:
      break;
  }
  // Printable characters only (ignore escape sequences / control bytes).
  if (
    str &&
    !/^[\x00-\x1f\x7f]$/.test(str) &&
    !key.sequence?.startsWith("\x1b")
  ) {
    return { name: "char", text: str };
  }
  return null;
}

/**
 * Attach a debounced keypress handler.
 * Returns a detach function.
 */
export function onKey(
  input: ReadStream,
  rl: RLInterface,
  handler: (e: KeyEvent) => void,
): () => void {
  emitKeypressEvents(input, rl);
  let lastKey = "";
  let lastAt = 0;

  const listener = (
    str: string | undefined,
    key: { name?: string; ctrl?: boolean; shift?: boolean; sequence?: string },
  ) => {
    const ev = normalizeKey(str, key);
    if (!ev) return;
    // Debounce: Windows terminals can emit press+repeat for one physical press.
    const sig = `${ev.name}:${ev.text ?? ""}`;
    const now = Date.now();
    if (sig === lastKey && now - lastAt < REPEAT_WINDOW_MS) return;
    lastKey = sig;
    lastAt = now;
    handler(ev);
  };

  input.on("keypress", listener);
  return () => input.off("keypress", listener);
}

/**
 * Install raw-mode + cursor restore guards. Any exit path restores the terminal.
 * Returns a disposer that also removes the guards.
 */
export function installTerminalGuards(
  input: ReadStream,
  output: WriteStream,
  opts: { handleSignals?: boolean; bracketedPaste?: boolean } = {},
): () => void {
  const wasRaw = input.isRaw;
  const bracketedPaste = opts.bracketedPaste === true;
  if (bracketedPaste) {
    try {
      output.write("\x1b[?2004h");
    } catch {
      /* stream not writable */
    }
  }

  const restore = () => {
    try {
      if (bracketedPaste) output.write("\x1b[?2004l");
      output.write("\x1b[?25h"); // show cursor
      output.write("\x1b[0m"); // reset attributes
      if (input.setRawMode) input.setRawMode(wasRaw ?? false);
    } catch {
      /* terminal already gone */
    }
  };

  const onSignal = () => {
    restore();
    process.exit(130);
  };
  const onUncaught = (err: unknown) => {
    restore();
    // Re-throw after restoring so the stack still prints.
    process.nextTick(() => {
      throw err;
    });
  };

  // The interactive TUI installs its own SIGINT policy (interrupt the run,
  // double-press to exit) and only wants the restore side of these guards.
  const handleSignals = opts.handleSignals !== false;

  process.on("exit", restore);
  if (handleSignals) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  process.on("uncaughtException", onUncaught);

  return () => {
    process.off("exit", restore);
    if (handleSignals) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
    process.off("uncaughtException", onUncaught);
  };
}

/** Hide cursor during rendering (restored by the guards above). */
export function hideCursor(output: WriteStream): void {
  output.write("\x1b[?25l");
}
export function showCursor(output: WriteStream): void {
  output.write("\x1b[?25h");
}
