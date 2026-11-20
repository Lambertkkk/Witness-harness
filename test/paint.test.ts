import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  drawRegion,
  rowsOf,
  INITIAL_PAINT_STATE,
  type DrawInput,
  type PaintState,
} from "../src/ui/paint.js";
import { setColorEnabled } from "../src/ui/theme.js";
import { Term, trimTrailingBlank } from "./helpers/term.js";

beforeEach(() => setColorEnabled(false)); // plain text => easy assertions

/** Feed one frame through a terminal and return the resulting paint state. */
function draw(term: Term, inp: DrawInput): PaintState {
  const { text, next } = drawRegion(inp);
  term.write(text);
  return next;
}

/** Independent ASCII reimplementation of greedy wrapping (for expectations). */
function chunks(s: string, cols: number): string[] {
  if (s.length === 0) return [""];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += cols) out.push(s.slice(i, i + cols));
  return out;
}

/** The unique screen row showing `text`. */
function findRow(term: Term, text: string): number {
  const hits: number[] = [];
  term.screenRows().forEach((r, i) => {
    if (r === text) hits.push(i);
  });
  expect(hits).toHaveLength(1);
  return hits[0]!;
}

describe("drawRegion repaint geometry (ADR 0023)", () => {
  it("a static repaint is idempotent: same grid, same cursor", () => {
    const term = new Term(24, 40);
    const base: Omit<DrawInput, "prev"> = {
      durable: ["alpha", "beta beta", "gamma " + "z".repeat(50)],
      above: ["HEADER", "------"],
      below: ["footer hint"],
      prompt: "> ",
      input: "typing here",
      inputCursor: 6,
      cols: 40,
      rows: 24,
    };
    const next1 = draw(term, { ...base, prev: INITIAL_PAINT_STATE });
    const rows1 = term.rawRows();
    const cursor1 = { ...term.cursor };
    expect(next1.flushed).toBe(0);

    const next2 = draw(term, { ...base, prev: next1 });
    expect(next2).toEqual(next1);
    expect(term.cursor).toEqual(cursor1);
    expect(term.rawRows()).toEqual(rows1);

    const next3 = draw(term, { ...base, prev: next2 });
    expect(next3).toEqual(next1);
    expect(term.cursor).toEqual(cursor1);
    expect(term.rawRows()).toEqual(rows1);
  });

  it("a wrapped durable line keeps its row count and never duplicates", () => {
    const term = new Term(24, 20);
    const long = "x".repeat(45); // 20 + 20 + 5 => three terminal rows
    const base: Omit<DrawInput, "prev"> = {
      durable: [long],
      above: ["hdr"],
      below: ["ftr"],
      prompt: "> ",
      input: "",
      inputCursor: 0,
      cols: 20,
      rows: 24,
    };
    const next1 = draw(term, { ...base, prev: INITIAL_PAINT_STATE });
    draw(term, { ...base, prev: next1 });

    expect(next1.flushed).toBe(0);
    expect(next1.aboveRows).toBe(4); // 3 kept rows + 1 above row
    // After the repaint the three wrapped rows exist exactly once each.
    expect(term.snapshot().filter((r) => /^x+$/.test(r))).toEqual([
      "x".repeat(20),
      "x".repeat(20),
      "x".repeat(5),
    ]);
    expect(trimTrailingBlank(term.snapshot())).toEqual([
      "x".repeat(20),
      "x".repeat(20),
      "x".repeat(5),
      "hdr",
      ">",
      "ftr",
    ]);
    expect(term.scrollback).toHaveLength(0);
    // The cursor lands exactly on the input line, right after the prompt.
    expect(term.screenRows()[term.cursor.row]).toBe(">");
    expect(term.cursor).toEqual({ row: 4, col: 2 });
  });
});

describe("input echo and cursor placement", () => {
  it("echoes the input after the prompt and offsets the cursor inside it", () => {
    const term = new Term(24, 80);
    draw(term, {
      durable: ["said hi"],
      above: [],
      below: [],
      prompt: "> ",
      input: "hello world",
      inputCursor: 5,
      cols: 80,
      rows: 24,
      prev: INITIAL_PAINT_STATE,
    });
    const inputRow = findRow(term, "> hello world");
    expect(term.screenRows()[0]).toBe("said hi");
    expect(inputRow).toBe(1);
    expect(term.cursor).toEqual({ row: inputRow, col: 7 }); // prompt width 2 + 5
  });

  it("tracks the cursor across an input that wraps to a second row", () => {
    const cols = 10;
    const run = (inputCursor: number): Term => {
      const term = new Term(24, cols);
      draw(term, {
        durable: ["note"],
        above: [],
        below: [],
        prompt: "> ",
        input: "abcdefghij",
        inputCursor,
        cols,
        rows: 24,
        prev: INITIAL_PAINT_STATE,
      });
      return term;
    };
    // prompt + input wraps at 10 columns into "> abcdefgh" + "ij".
    const term7 = run(7);
    const row7 = findRow(term7, "> abcdefgh");
    expect(term7.screenRows()[row7 + 1]).toBe("ij");
    expect(term7.cursor).toEqual({ row: row7, col: 9 });

    const term9 = run(9);
    const row9 = findRow(term9, "> abcdefgh");
    expect(term9.cursor).toEqual({ row: row9 + 1, col: 1 });

    // At the exact wrap boundary the byte contract is ambiguous (end of the
    // first row vs start of the second); assert the invariant instead: the
    // visible offset from the input start equals the requested cursor offset.
    const term8 = run(8);
    const row8 = findRow(term8, "> abcdefgh");
    const offset = (term8.cursor.row - row8) * cols + term8.cursor.col;
    expect(offset).toBe(2 + 8); // prompt width + inputCursor
    expect(term8.cursor.row === row8 || term8.cursor.row === row8 + 1).toBe(
      true,
    );
  });
});

describe("shrinking frames leave no residue", () => {
  const base = {
    above: ["hdr"],
    below: ["ftr"],
    prompt: "> ",
    input: "",
    inputCursor: 0,
    cols: 40,
    rows: 24,
  };

  it("erases transcript rows when the durable list shrinks between draws", () => {
    const term = new Term(24, 40);
    const next1 = draw(term, {
      ...base,
      durable: ["d0 line", "d1 line", "d2 line", "d3 line", "d4 line"],
      prev: INITIAL_PAINT_STATE,
    });
    expect(next1.aboveRows).toBe(6); // 5 kept rows + 1 above row
    // State-reset style shrink: a fresh prev matching the old next.
    const next2 = draw(term, {
      ...base,
      durable: ["d0 line", "d1 line"],
      prev: next1,
    });
    expect(next2.aboveRows).toBe(3);
    expect(next2.flushed).toBe(0);
    expect(trimTrailingBlank(term.snapshot())).toEqual([
      "d0 line",
      "d1 line",
      "hdr",
      ">",
      "ftr",
    ]);
    // The rows that used to hold d2..d4 are blank on screen.
    for (const row of term.screenRows().slice(5)) expect(row).toBe("");
    expect(term.snapshot().join("\n")).not.toContain("d2 line");
    expect(term.snapshot().join("\n")).not.toContain("d4 line");
  });

  it("erases chrome rows when `above` shrinks between draws", () => {
    const term = new Term(24, 40);
    const durable = ["d0 line", "d1 line", "d2 line", "d3 line", "d4 line"];
    const next1 = draw(term, {
      ...base,
      durable,
      above: ["a0", "a1", "a2"],
      prev: INITIAL_PAINT_STATE,
    });
    expect(next1.aboveRows).toBe(8); // 5 kept rows + 3 above rows
    draw(term, { ...base, durable, above: ["ax"], prev: next1 });
    expect(trimTrailingBlank(term.snapshot())).toEqual([
      "d0 line",
      "d1 line",
      "d2 line",
      "d3 line",
      "d4 line",
      "ax",
      ">",
      "ftr",
    ]);
    // The old input + below rows (rows 8-9) are blank, old `above` is gone.
    for (const row of term.screenRows().slice(8)) expect(row).toBe("");
    const all = term.snapshot().join("\n");
    for (const stale of ["a0", "a1", "a2"]) expect(all).not.toContain(stale);
  });
});

describe("one-shot append lines", () => {
  it("lands above the region once and is never repainted", () => {
    const term = new Term(24, 80);
    const base: Omit<DrawInput, "prev" | "append"> = {
      durable: ["alpha", "beta"],
      above: [],
      below: [],
      prompt: "> ",
      input: "x",
      inputCursor: 1,
      cols: 80,
      rows: 24,
    };
    const next1 = draw(term, {
      ...base,
      append: ["printed output"],
      prev: INITIAL_PAINT_STATE,
    });
    expect(next1.flushed).toBe(0); // one-shot output is not durable state
    expect(trimTrailingBlank(term.snapshot())).toEqual([
      "printed output",
      "alpha",
      "beta",
      "> x",
    ]);
    expect(term.cursor).toEqual({ row: 3, col: 3 }); // prompt width 2 + 1

    // The next frame carries no append; the one-shot line stays put, once.
    const next2 = draw(term, { ...base, prev: next1 });
    expect(next2).toEqual(next1);
    expect(trimTrailingBlank(term.snapshot())).toEqual([
      "printed output",
      "alpha",
      "beta",
      "> x",
    ]);
    expect(term.snapshot().filter((r) => r === "printed output")).toHaveLength(
      1,
    );
    expect(term.cursor).toEqual({ row: 3, col: 3 });
  });
});

describe("paging keeps a tall transcript duplicate-free", () => {
  it("never duplicates a durable line across screen + scrollback", () => {
    const cols = 20;
    const rows = 12;
    const term = new Term(rows, cols);
    // Every line carries a unique tag; wrapped lines spell the tag out per row
    // so each terminal row is attributable to exactly one logical line.
    const pad = (s: string) => s + ".".repeat(cols - s.length);
    const lines: string[] = [];
    for (let i = 0; i < 30; i++) {
      lines.push(
        i % 5 === 4
          ? pad(`t${i}-1`) + pad(`t${i}-2`) + `t${i}-3`
          : `t${i} short row`,
      );
    }
    const chrome: Omit<DrawInput, "prev" | "durable"> = {
      above: ["HDR", "----"],
      below: ["FTR"],
      prompt: "> ",
      input: "",
      inputCursor: 0,
      cols,
      rows,
    };
    let state: PaintState = INITIAL_PAINT_STATE;
    let lastFlushed = 0;
    for (let k = 1; k <= lines.length; k++) {
      const durable = lines.slice(0, k);
      state = draw(term, { ...chrome, durable, prev: state });

      // (a) everything visible is exactly the transcript, each line once.
      expect(trimTrailingBlank(term.snapshot())).toEqual([
        ...durable.flatMap((l) => chunks(l, cols)),
        "HDR",
        "----",
        ">",
        "FTR",
      ]);
      // (b) flushed only grows.
      expect(state.flushed).toBeGreaterThanOrEqual(lastFlushed);
      lastFlushed = state.flushed;
      // (c) the newest line is on the live screen, and the cursor on input.
      const newest = chunks(lines[k - 1]!, cols)[0]!;
      expect(term.screenRows()).toContain(newest);
      expect(term.screenRows()[term.cursor.row]).toBe(">");
      expect(term.cursor.col).toBe(2);
    }
    expect(lastFlushed).toBeGreaterThan(0); // paging actually committed rows
  });
});

describe("flushAll commits the whole turn", () => {
  it("moves every durable line out of the live region", () => {
    const term = new Term(24, 80);
    const base: Omit<DrawInput, "prev" | "flushAll"> = {
      durable: ["turn line one", "turn line two", "turn line three"],
      above: ["HDR"],
      below: ["FTR"],
      prompt: "> ",
      input: "",
      inputCursor: 0,
      cols: 80,
      rows: 24,
    };
    const next1 = draw(term, {
      ...base,
      flushAll: true,
      prev: INITIAL_PAINT_STATE,
    });
    expect(next1.flushed).toBe(base.durable.length);
    expect(trimTrailingBlank(term.snapshot())).toEqual([
      "turn line one",
      "turn line two",
      "turn line three",
      "HDR",
      ">",
      "FTR",
    ]);

    // The following frame repaints only the chrome + input.
    const next2 = draw(term, { ...base, prev: next1 });
    expect(next2.flushed).toBe(3);
    const regionStart = term.cursor.row - next2.aboveRows;
    expect(term.screenRows().slice(regionStart, regionStart + 3)).toEqual([
      "HDR",
      ">",
      "FTR",
    ]);
    // Each transcript line still appears exactly once above the region.
    expect(trimTrailingBlank(term.snapshot())).toEqual([
      "turn line one",
      "turn line two",
      "turn line three",
      "HDR",
      ">",
      "FTR",
    ]);
    expect(term.cursor).toEqual({ row: 4, col: 2 });
  });
});

describe("rowsOf counts terminal rows", () => {
  it("an empty line is one row and long lines round up", () => {
    expect(rowsOf([], 80)).toBe(0);
    expect(rowsOf([""], 80)).toBe(1);
    expect(rowsOf(["x"], 80)).toBe(1);
    expect(rowsOf(["x".repeat(80)], 80)).toBe(1);
    expect(rowsOf(["x".repeat(81)], 80)).toBe(2);
    expect(rowsOf(["x".repeat(165)], 80)).toBe(3);
    expect(rowsOf(["a".repeat(10)], 10)).toBe(1);
    expect(rowsOf(["b".repeat(25)], 10)).toBe(3);
    expect(rowsOf(["gamma " + "z".repeat(50)], 40)).toBe(2);
    expect(rowsOf(["", "long " + "q".repeat(60), ""], 20)).toBe(1 + 4 + 1);
  });
});

describe("terminal presentation hygiene (ADR 0027)", () => {
  const base: Omit<DrawInput, "prev"> = {
    durable: ["line one", "line two"],
    above: ["HEADER"],
    below: ["footer"],
    prompt: "  > ",
    input: "",
    inputCursor: 0,
    cols: 40,
    rows: 24,
  };

  it("wraps every frame in Synchronized Output (BSU/ESU)", () => {
    // Terminals that support DECSET 2026 present the frame atomically, so the
    // erase-then-redraw pair is never caught half-applied (white flash / tear).
    const { text } = drawRegion({ ...base, prev: INITIAL_PAINT_STATE });
    expect(text.startsWith("\x1b[?2026h")).toBe(true);
    expect(text.endsWith("\x1b[?2026l")).toBe(true);
  });

  it("never paints trailing whitespace, even with an empty input", () => {
    // The composer prompt ends in a space ("  > "). Painting it verbatim put a
    // dangling space on screen, which breaks drag-select copy in Windows
    // Terminal.
    const term = new Term(24, 40);
    draw(term, { ...base, prev: INITIAL_PAINT_STATE });
    for (const row of term.paintedRows()) expect(row).toBe(row.trimEnd());
  });

  it("keeps the cursor on the input row after an empty-input paint", () => {
    const term = new Term(24, 40);
    draw(term, { ...base, prev: INITIAL_PAINT_STATE });
    expect(term.cursor.row).toBeGreaterThanOrEqual(0);
    expect(term.screenRows()[term.cursor.row] ?? "").toContain(">");
  });
});

describe("ADR 0032: a resize must not replay the turn", () => {
  const tall = Array.from({ length: 40 }, (_, i) => `body ${i}`);
  const opts = (prev: PaintState, cols = 60) => ({
    durable: tall,
    above: [] as string[],
    below: [] as string[],
    prompt: "  > ",
    input: "",
    inputCursor: 0,
    cols,
    rows: 24,
    prev,
  });
  const rowsEmitted = (t: string) => (t.match(/\x1b\[2K/g) ?? []).length;

  it("REGRESSION: resetting the paint state redraws the whole turn", () => {
    // This pins the OLD onResize behaviour: `pstate = {...INITIAL_PAINT_STATE}`
    // sets flushed to 0, and the next frame re-emits every line of the turn —
    // including rows the terminal had already scrolled into scrollback, where
    // no escape sequence can reach them. That is the ghost copy.
    const first = drawRegion(opts(INITIAL_PAINT_STATE));
    expect(first.next.flushed).toBeGreaterThan(0);

    const afterReset = drawRegion(opts({ ...INITIAL_PAINT_STATE }));
    expect(rowsEmitted(afterReset.text)).toBeGreaterThan(tall.length);
    expect(afterReset.text).toContain("body 0");
  });

  it("keeping `flushed` across a resize emits only what is left", () => {
    // What onResize does now: forget the geometry, keep the flush cursor.
    const first = drawRegion(opts(INITIAL_PAINT_STATE));
    const committed = first.next.flushed;
    const afterResize = drawRegion(
      opts({ aboveRows: 0, flushed: committed }, 50),
    );
    expect(rowsEmitted(afterResize.text)).toBeLessThan(tall.length);
    expect(afterResize.text).not.toContain("body 0");
  });

  it("a growing head keeps the boundary correct without extra state", () => {
    // Verified NOT to be a bug: flushCount adapts, so flushed still advances by
    // the head growth. Pinned so a future change cannot quietly break it.
    const first = drawRegion(opts(INITIAL_PAINT_STATE));
    const grown = ["think 0", "think 1", ...tall];
    const second = drawRegion({
      ...opts(first.next),
      durable: grown,
    });
    expect(second.next.flushed).toBe(first.next.flushed + 2);
    expect(second.text).not.toContain("body 0");
  });
});

describe("ADR 0032: onResize must not reset the flush cursor", () => {
  it("the resize handler preserves `flushed` and drops only the geometry", () => {
    // A source-level pin. `onResize` lives on the Renderer and mutates the
    // module-level `tuiBuf`, so it cannot be driven in isolation without a real
    // terminal; the byte-level effect is covered by the drawRegion tests above.
    // What must never come back is the full state reset, which zeroed `flushed`
    // and made the next frame re-emit the entire turn.
    const src = readFileSync(
      resolve(
        fileURLToPath(new URL(".", import.meta.url)),
        "..",
        "src",
        "cli.ts",
      ),
      "utf8",
    );
    const body = src.slice(src.indexOf("onResize(): void {"));
    const end = body.indexOf("\n  }", body.indexOf("this.paintNow();"));
    const handler = body.slice(0, end);
    expect(handler).toContain("flushed: tuiBuf.pstate.flushed");
    expect(handler).not.toContain("{ ...INITIAL_PAINT_STATE }");
  });
});
