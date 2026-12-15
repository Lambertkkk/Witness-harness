import { describe, expect, it } from "vitest";
import {
  expandedAnchorKey,
  isBatchArrival,
  windowStartIndex,
} from "./transcriptWindow";

const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}` }));

describe("windowStartIndex", () => {
  it("renders everything when it fits in one window", () => {
    expect(windowStartIndex(nodes(10), null, 80)).toBe(0);
    expect(windowStartIndex(nodes(10), "k3", 80)).toBe(0);
  });

  it("tail mode renders only the last window", () => {
    expect(windowStartIndex(nodes(200), null, 80)).toBe(120);
  });

  it("anchors by key so a prepend does not move the top", () => {
    const before = nodes(200);
    const afterPrepend = [...nodes(50).map((n) => ({ key: `old-${n.key}` })), ...before];
    // Anchor was the old top (index 120); after prepending 50 nodes the
    // same node sits at 170 and must stay the top.
    expect(windowStartIndex(afterPrepend, "k120", 80)).toBe(170);
  });

  it("falls back to the tail window when the anchor vanished", () => {
    expect(windowStartIndex(nodes(200), "gone", 80)).toBe(120);
  });
});

describe("expandedAnchorKey", () => {
  it("expands one window upward from tail mode", () => {
    const all = nodes(200);
    const anchor = expandedAnchorKey(all, null, 80);
    expect(anchor).toBe("k40");
    expect(windowStartIndex(all, anchor, 80)).toBe(40);
  });

  it("expands to the very top without overshooting", () => {
    const all = nodes(100);
    const anchor = expandedAnchorKey(all, "k20", 80);
    expect(anchor).toBe("k0");
    expect(windowStartIndex(all, anchor, 80)).toBe(0);
  });

  it("returns the unchanged anchor when nothing is hidden above", () => {
    const all = nodes(100);
    expect(expandedAnchorKey(all, "k0", 80)).toBe("k0");
    expect(expandedAnchorKey(nodes(10), null, 80)).toBeNull();
  });
});

describe("isBatchArrival", () => {
  it("treats replay-sized jumps as batches, single live nodes as streaming", () => {
    expect(isBatchArrival(0, 300)).toBe(true);
    expect(isBatchArrival(50, 51)).toBe(false);
    expect(isBatchArrival(50, 58)).toBe(false);
    expect(isBatchArrival(50, 59)).toBe(true);
    expect(isBatchArrival(100, 90)).toBe(false);
  });
});
