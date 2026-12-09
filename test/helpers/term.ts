/**
 * A small ANSI terminal emulator for painter tests (ADR 0023).
 *
 * Just enough to replay harness output and assert on the resulting screen:
 * CSI A (cursor up), CSI C (cursor right), CSI K (erase in line), CSI J (erase
 * in display), printable characters, "\n" (newline: next row at column 0,
 * scrolling the top row into scrollback past the bottom) and "\r". Any other
 * escape sequence is consumed and ignored rather than crashing.
 *
 * Each row also tracks how far the painter has actually written since the last
 * erase (`touched`), so tests can inspect painted content (via `paintedRows`)
 * without mistaking grid padding for trailing whitespace.
 */

import { width } from "../../src/ui/theme.js";

type Scrolled = { text: string; touched: number };

/** Sentinel for the second cell of a double-width glyph. */
export const WIDE_CONT = "\u0000";

export class Term {
  readonly rows: number;
  readonly cols: number;
  grid: string[][];
  touched: number[];
  scrollback: Scrolled[] = [];
  cursor = { row: 0, col: 0 };

  constructor(rows: number, cols: number) {
    this.rows = rows;
    this.cols = cols;
    this.grid = Array.from({ length: rows }, () => this.blank());
    this.touched = new Array<number>(rows).fill(0);
  }

  private blank(): string[] {
    return new Array<string>(this.cols).fill(" ");
  }

  write(text: string): void {
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "\x1b") {
        i = this.csi(text, i);
      } else if (ch === "\n") {
        this.newline();
        i += 1;
      } else if (ch === "\r") {
        this.cursor.col = 0;
        i += 1;
      } else {
        if (ch.codePointAt(0)! >= 32) this.putChar(ch, width(ch));
        i += 1;
      }
    }
  }

  /** Parse one escape sequence starting at `start`; returns the next index. */
  private csi(text: string, start: number): number {
    let i = start + 1;
    if (text[i] !== "[") return i; // unknown short escape: drop the ESC
    i += 1;
    // Private-mode introducer (`\x1b[?2026h` = Synchronized Output BSU/ESU).
    let privateMode = false;
    if (text[i] === "?") {
      privateMode = true;
      i += 1;
    }
    const p0 = i;
    while (i < text.length && /[0-9;]/.test(text[i]!)) i += 1;
    const params = text.slice(p0, i);
    const final = text[i] ?? "";
    i += 1;
    const arg = Number.parseInt(params.split(";")[0] ?? "", 10);
    const count = arg >= 1 ? arg : 1;
    // DECSET/DECRST 2026 only asks the terminal to present the frame
    // atomically; it moves nothing, so the emulator just consumes it.
    if (privateMode) return i;
    switch (final) {
      case "A":
        this.cursor.row = Math.max(0, this.cursor.row - count);
        break;
      case "C":
        this.cursor.col = Math.min(this.cols, this.cursor.col + count);
        break;
      case "K": {
        const row = this.grid[this.cursor.row]!;
        const mode = Number.isNaN(arg) ? 0 : arg;
        if (mode === 2) {
          for (let c = 0; c < this.cols; c++) row[c] = " ";
          this.touched[this.cursor.row] = 0;
        } else if (mode === 1) {
          for (let c = 0; c <= this.cursor.col && c < this.cols; c++)
            row[c] = " ";
        } else {
          for (let c = this.cursor.col; c < this.cols; c++) row[c] = " ";
          this.touched[this.cursor.row] = Math.min(
            this.touched[this.cursor.row]!,
            this.cursor.col,
          );
        }
        break;
      }
      case "J": {
        const mode = Number.isNaN(arg) ? 0 : arg;
        if (mode === 0) {
          const cur = this.grid[this.cursor.row]!;
          for (let c = this.cursor.col; c < this.cols; c++) cur[c] = " ";
          this.touched[this.cursor.row] = Math.min(
            this.touched[this.cursor.row]!,
            this.cursor.col,
          );
          for (let r = this.cursor.row + 1; r < this.rows; r++) {
            this.grid[r] = this.blank();
            this.touched[r] = 0;
          }
        } else if (mode === 2) {
          this.grid = Array.from({ length: this.rows }, () => this.blank());
          this.touched.fill(0);
        }
        break;
      }
      default:
        break; // ignore unknown CSI (SGR colors, cursor show/hide, ...)
    }
    return i;
  }

  private putChar(ch: string, w = 1): void {
    if (this.cursor.col + w > this.cols) {
      this.cursor.col = 0;
      this.cursor.row += 1;
      this.scrollIfNeeded();
    }
    this.grid[this.cursor.row]![this.cursor.col] = ch;
    // Mark the remaining cells of a wide glyph so `text()` can drop them.
    for (let k = 1; k < w; k++) {
      if (this.cursor.col + k < this.cols)
        this.grid[this.cursor.row]![this.cursor.col + k] = WIDE_CONT;
    }
    this.touched[this.cursor.row] = Math.max(
      this.touched[this.cursor.row]!,
      this.cursor.col + w,
    );
    this.cursor.col += w;
  }

  private newline(): void {
    this.cursor.col = 0;
    this.cursor.row += 1;
    this.scrollIfNeeded();
  }

  private scrollIfNeeded(): void {
    if (this.cursor.row >= this.rows) {
      this.scrollback.push({
        text: this.grid.shift()!.join(""),
        touched: this.touched.shift()!,
      });
      this.grid.push(this.blank());
      this.touched.push(0);
      this.cursor.row = this.rows - 1;
    }
  }

  /** Live screen rows, trailing padding kept (exact cell comparison). */
  rawRows(): string[] {
    return this.grid.map((r) => r.join(""));
  }

  /** Live screen rows with trailing whitespace trimmed. */
  screenRows(): string[] {
    return this.rawRows().map((r) => r.replace(/\s+$/, ""));
  }

  /** Everything a user could scroll back to: scrollback ++ live screen. */
  snapshot(): string[] {
    return [...this.scrollback.map((r) => r.text), ...this.rawRows()].map((r) =>
      r.replace(/\s+$/, ""),
    );
  }

  /**
   * Snapshot with wide-character continuation cells removed, so tests can
   * assert on visible text (`没有可回滚`) instead of the padded grid
   * (`没 有 可 回 滚`). ADR 0046: the grid now reserves two cells per wide
   * glyph, which is what a real terminal shows.
   */
  text(): string[] {
    return this.snapshot().map((r) =>
      r.split(WIDE_CONT).join(""),
    );
  }

  /**
   * Rows exactly as painted since each row's last erase (no trimming): what a
   * terminal would show as the writer's own bytes, grid padding excluded.
   */
  paintedRows(): string[] {
    return [
      ...this.scrollback.map((r) => r.text.slice(0, r.touched)),
      ...this.grid.map((r, i) => r.join("").slice(0, this.touched[i]!)),
    ];
  }
}

/** Drop blank rows at the end of a row list (screen residue below a frame). */
export function trimTrailingBlank(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}
