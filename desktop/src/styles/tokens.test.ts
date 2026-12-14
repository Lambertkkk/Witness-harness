/**
 * Column-surface acceptance test (v3 §3).
 *
 * The rule under test:
 *   - Scanning DOWN any one column at three heights must return the SAME hex
 *     (the column owns its background; segments are transparent).
 *   - Scanning ACROSS the three columns at one height must return THREE
 *     different hexes (the columns are distinct surfaces).
 *
 * This is a pure function over computed styles, so it runs in jsdom-like
 * conditions without a real renderer: we assert the CSS contract by reading
 * the token values the components actually resolve to.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const TOKENS = readFileSync(
  join(__dirname, "..", "styles", "tokens.css"),
  "utf8",
);

/** Pull a custom property's declared value out of the :root block. */
function token(name: string, block = "dark"): string {
  const scope =
    block === "dark"
      ? TOKENS.split("[data-theme=\"light\"]")[0]
      : TOKENS.split("[data-theme=\"light\"]")[1] ?? "";
  const m = new RegExp(`--${name}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(scope);
  if (!m) throw new Error(`token --${name} not found in ${block} scope`);
  return m[1].toLowerCase();
}

function luma(hex: string): number {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

describe("column surfaces: dark ladder", () => {
  it("dark: every adjacent surface is >= 6 apart on the 0-255 scale", () => {
    // Bottom to top: sidebar < dock < canvas < composer < elevated. The
    // dock is near-black (one step above the sidebar, below the canvas
    // it frames) per user request; the composer sits just above the
    // canvas (near-flush). Each step must still be perceptible, which
    // is what "no two elements sit on the same black" means.
    const ladder = [
      ["sidebar", luma(token("color-sidebar"))],
      ["dock", luma(token("color-dock"))],
      ["canvas", luma(token("color-canvas"))],
      ["composer", luma(token("color-composer"))],
      ["elevated", luma(token("color-elevated"))],
    ] as const;

    for (let i = 1; i < ladder.length; i++) {
      const [prevName, prev] = ladder[i - 1];
      const [name, cur] = ladder[i];
      expect(cur, `${name} must be brighter than ${prevName}`).toBeGreaterThan(prev);
      expect(cur - prev, `${name} vs ${prevName} step too small`).toBeGreaterThanOrEqual(6);
    }
  });

  it("light: rails sit below the canvas (inverted order is correct)", () => {
    const sidebar = luma(token("color-sidebar", "light"));
    const canvas = luma(token("color-canvas", "light"));
    const dock = luma(token("color-dock", "light"));

    // On a light surface the content area is the brightest thing, so both
    // rails must be DARKER than it — monotonic in the opposite direction.
    expect(canvas).toBeGreaterThan(sidebar);
    expect(canvas).toBeGreaterThan(dock);
    expect(canvas - sidebar).toBeGreaterThanOrEqual(6);
    expect(canvas - dock).toBeGreaterThanOrEqual(4);
  });

  it("composer sits between canvas and elevated (near-flush, not floating)", () => {
    const canvas = luma(token("color-canvas"));
    const elevated = luma(token("color-elevated"));
    const composer = luma(token("color-composer"));
    expect(composer - canvas).toBeGreaterThanOrEqual(6);
    expect(elevated - composer).toBeGreaterThanOrEqual(6);
  });

  it("the three columns are three DISTINCT hex values", () => {
    const set = new Set([
      token("color-sidebar"),
      token("color-canvas"),
      token("color-dock"),
    ]);
    expect(set.size).toBe(3);
  });

  it.each(["dark", "light"] as const)(
    "%s: the whole ladder steps by >= 6 in perceptual order",
    (theme) => {
      // Light inverts the rails, so the ladder is sorted by luminance rather
      // than read in declaration order — "one step" has to mean the same thing
      // in both themes, or the squint test only works half the time.
      const names = ["base", "sidebar", "canvas", "dock", "elevated", "composer"];
      const ladder = names
        .map((n) => [n, luma(token(`color-${n}`, theme))] as const)
        .sort((a, b) => a[1] - b[1]);

      for (let i = 1; i < ladder.length; i++) {
        const [prevName, prev] = ladder[i - 1];
        const [name, cur] = ladder[i];
        expect(
          cur - prev,
          `${theme}: ${name} (${cur.toFixed(1)}) vs ${prevName} (${prev.toFixed(1)})`,
        ).toBeGreaterThanOrEqual(6);
      }

      // Distinctness: no two surfaces may collapse onto one value.
      expect(new Set(ladder.map(([, v]) => v)).size).toBe(ladder.length);
    },
  );
});

describe("grid constitution", () => {
  it("heads and feet share one height across all columns", () => {
    expect(TOKENS).toMatch(/--col-head-height:\s*44px/);
    expect(TOKENS).toMatch(/--col-foot-height:\s*46px/);
  });

  it("structural segments are transparent by contract", () => {
    expect(TOKENS).toMatch(/--col-segment-bg:\s*transparent/);
  });

  // Regression: --indicator/--select-min/--caret-width were consumed
  // by components but missing from the generator output for a whole
  // release while every test stayed green. Pin their presence (and
  // --color-overlay per theme + --radius-card per override theme).
  it("generator emits every consumed layout token", () => {
    expect(TOKENS).toMatch(/--indicator:\s*\d+px/);
    expect(TOKENS).toMatch(/--select-min:\s*\d+px/);
    expect(TOKENS).toMatch(/--caret-width:\s*\d+px/);
    expect(TOKENS.match(/--color-overlay:/g)).toHaveLength(8);
    expect(TOKENS.match(/--radius-card:/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it("content blocks use one radius, composer is the only exception", () => {
    const blockRadius = /--radius-block:\s*(\d+)px/.exec(TOKENS)?.[1];
    const cardRadius = /--radius-card:\s*(\d+)px/.exec(TOKENS)?.[1];
    const composerRadius = /--radius-composer:\s*(\d+)px/.exec(TOKENS)?.[1];
    expect(blockRadius).toBe(cardRadius);
    expect(composerRadius).not.toBe(blockRadius);
  });
});
