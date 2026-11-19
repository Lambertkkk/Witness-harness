/**
 * Live-region painter (ADR 0023).
 *
 * The TUI owns one contiguous block of rows at the bottom of the screen and
 * repaints it in place every frame. Everything above that block is scrollback
 * and must never be touched.
 *
 * Three bugs made scrolling up replay earlier chat over and over:
 *  1. the painter counted LOGICAL lines instead of terminal ROWS, so a single
 *     wrapped line left the cursor short and the previous frame stayed on
 *     screen as a duplicate;
 *  2. readline's `❯ ` prompt line was never accounted for, so every frame
 *     drifted one row further down;
 *  3. a frame taller than the screen made `\x1b[NA` clamp at the top row and
 *     overwrite scrollback.
 *
 * The fix: the painter owns the input line too (readline writes to a detached
 * sink), counts real rows, and — when a turn outgrows the screen — commits the
 * oldest transcript lines to scrollback while keeping the newest ones in the
 * region. Output is append-only, so scrolling up shows each line exactly once.
 *
 * `drawRegion` is pure: it returns the bytes to write plus the next state, so
 * the geometry is unit-testable without a terminal.
 */
import { width } from "./theme.js";
import { wrap } from "./ui.js";

export type PaintState = {
  /** Rows of the live region that sit above the cursor row. */
  aboveRows: number;
  /** Durable lines already committed to scrollback (never repainted). */
  flushed: number;
};

export const INITIAL_PAINT_STATE: PaintState = { aboveRows: 0, flushed: 0 };
export type DrawInput = {
  /** Transcript of the running turn: append-only, oldest first. */
  durable: string[];
  /** Chrome directly above the input line (e.g. the composer hairline). */
  above: string[];
  /** Chrome below the input line (e.g. the footer hints). */
  below: string[];
  /** One-shot output: committed above the region, never repainted. */
  append?: string[];
  /** Composer prompt, e.g. "  › " (may carry ANSI). */
  prompt: string;
  /** Current input buffer. */
  input: string;
  /** Cursor offset inside `input` (not counting the prompt). */
  inputCursor: number;
  cols: number;
  /** Terminal height, used to keep the live region on screen. */
  rows: number;
  prev: PaintState;
  /** Commit every durable line (turn finished / output printed). */
  flushAll?: boolean;
};

export type DrawResult = { text: string; next: PaintState };

/** Wrap one logical line into terminal rows (an empty line still takes one). */
function segments(line: string, cols: number): string[] {
  const out = wrap(line, cols);
  return out.length ? out : [""];
}

/** Rows a list of logical lines occupies at `cols`. */
export function rowsOf(lines: string[], cols: number): number {
  let n = 0;
  for (const l of lines) n += segments(l, cols).length;
  return n;
}

/** Where `offset` (visible columns) lands inside a wrapped block. */
function locate(segs: string[], offset: number): { row: number; col: number } {
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    const w = width(segs[i]!);
    if (offset <= acc + w) return { row: i, col: offset - acc };
    acc += w;
  }
  const last = Math.max(0, segs.length - 1);
  return { row: last, col: width(segs[last] ?? "") };
}

export function drawRegion(inp: DrawInput): DrawResult {
  const cols = Math.max(8, Math.floor(inp.cols) || 80);
  const rows = Math.max(8, Math.floor(inp.rows) || 24);
  const prev = inp.prev;

  const inputSegs = segments(inp.prompt + inp.input, cols);
  const inputRows = inputSegs.length;
  const clampedCursor = Math.max(
    0,
    Math.min(inp.inputCursor, inp.input.length),
  );
  const cursor = locate(
    inputSegs,
    width(inp.prompt) + width(inp.input.slice(0, clampedCursor)),
  );

  const aboveRows = rowsOf(inp.above, cols);
  const belowRows = rowsOf(inp.below, cols);

  // Keep one spare row so the cursor-up count can never clamp at the top row.
  const budget = Math.max(6, rows - 1);
  const chrome = aboveRows + belowRows + inputRows;
  const tail = inp.durable.slice(prev.flushed);
  const total = inp.durable.length - prev.flushed;

  let flushCount = 0;
  if (inp.flushAll) {
    flushCount = total;
  } else {
    let used = rowsOf(tail, cols);
    while (chrome + used > budget && flushCount < total) {
      used -= segments(inp.durable[prev.flushed + flushCount]!, cols).length;
      flushCount++;
    }
  }

  const committed = inp.durable.slice(prev.flushed, prev.flushed + flushCount);
  const kept = inp.durable.slice(prev.flushed + flushCount);

  // Synchronized Output (DECSET 2026): terminals that support it buffer the
  // whole frame and present it atomically, so the erase-then-redraw pair can
  // never be caught mid-flight as a white flash / torn lines. Terminals that
  // don't know the sequence ignore it, so this is safe unconditionally.
  const out: string[] = ["\x1b[?2026h"];
  if (prev.aboveRows > 0) out.push(`\x1b[${prev.aboveRows}A`);
  out.push("\r");

  const emit = (line: string) => {
    for (const seg of segments(line, cols)) out.push("\x1b[2K" + seg + "\n");
  };

  for (const line of inp.append ?? []) emit(line);
  for (const line of committed) emit(line);

  // Erase the tail of the previous frame so shorter frames leave no residue.
  out.push("\x1b[J");

  const region = [...kept, ...inp.above];
  for (const line of region) emit(line);

  // The input line stays open (no trailing newline) so the cursor can sit on
  // it; chrome that belongs below the composer is painted afterwards.
  for (let i = 0; i < inputSegs.length; i++) {
    // Never leave trailing whitespace on screen: it breaks drag-select copy in
    // Windows Terminal. The prompt itself ends in a space, so an empty input
    // would otherwise paint "  › " with a dangling space.
    const seg =
      i === inputSegs.length - 1 ? inputSegs[i]!.trimEnd() : inputSegs[i]!;
    out.push((i === 0 ? "\x1b[2K" : "") + seg);
    if (i < inputSegs.length - 1) out.push("\n");
  }
  for (const line of inp.below) {
    for (const seg of segments(line, cols)) out.push("\n\x1b[2K" + seg);
  }

  const lastInputRow = inputSegs.length - 1;
  const up = belowRows + (lastInputRow - cursor.row);
  if (up > 0) out.push(`\x1b[${up}A`);
  out.push("\r");
  if (cursor.col > 0) out.push(`\x1b[${cursor.col}C`);

  const next: PaintState = {
    aboveRows: rowsOf(region, cols) + cursor.row,
    flushed: prev.flushed + flushCount,
  };
  // Close the synchronized-output block.
  out.push("\x1b[?2026l");
  return { text: out.join(""), next };
}
