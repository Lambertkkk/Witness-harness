/** Display width of a string (CJK / fullwidth / emoji count as 2 columns). */
const ANSI = /\x1b\[[0-9;]*m/g;

export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s.replace(ANSI, "")) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 32 || (c >= 0x300 && c <= 0x36f)) continue;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe10 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff);
    w += wide ? 2 : 1;
  }
  return w;
}

/**
 * Find the best index at which to flush a streaming text buffer.
 * Prefer the last newline / sentence break / comma within the width budget;
 * returns -1 when there is still nothing worth flushing.
 *
 * Used by the TUI so a long paragraph streams progressively instead of
 * appearing all at once only when a newline finally arrives (ADR 0014).
 */
export function findFlushPoint(buf: string, maxCols: number): number {
  let best = -1;
  for (let i = 0; i < buf.length; i++) {
    const ch = buf[i]!;
    if (ch === "\n") return i + 1;
    if ("，。！？；,.!?;: ".includes(ch)) best = i + 1;
    if (displayWidth(buf.slice(0, i + 1)) >= maxCols) {
      return best > 0 ? best : i + 1;
    }
  }
  return -1;
}
