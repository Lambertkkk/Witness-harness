import { describe, expect, it } from "vitest";
import { formatDuration, formatRelative, formatTimestamp, todoKeys } from "./format";

describe("formatDuration", () => {
  it("formats sub-minute values at 1dp", () => {
    expect(formatDuration(400)).toBe("0.4s");
    expect(formatDuration(2300)).toBe("2.3s");
    expect(formatDuration(59_900)).toBe("59.9s");
    expect(formatDuration(59_950)).toBe("1m");
  });
  it("minutes form, incl. the 60s rollover edge", () => {
    expect(formatDuration(60_000)).toBe("1m");
    expect(formatDuration(72_000)).toBe("1m 12s");
    expect(formatDuration(119_600)).toBe("2m");
  });
  it("guards non-finite and negative input", () => {
    expect(formatDuration(-5)).toBe("0s");
    expect(formatDuration(Number.NaN)).toBe("0s");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("0s");
  });
});

const NOW = new Date(2026, 11, 9, 12, 0, 0).getTime();

describe("formatRelative", () => {
  it("just now", () => {
    expect(formatRelative(NOW - 10_000, NOW)).toBe("刚刚");
  });
  it("minutes and hours", () => {
    expect(formatRelative(NOW - 5 * 60_000, NOW)).toBe("5分钟前");
    expect(formatRelative(NOW - 2 * 3_600_000, NOW)).toBe("2小时前");
  });
  it("days, then calendar date", () => {
    expect(formatRelative(NOW - 3 * 86_400_000, NOW)).toBe("3天前");
    const old = new Date(2026, 0, 15).getTime();
    expect(formatRelative(old, NOW)).toBe("1月15日");
  });
  it("future timestamps clamp to just-now", () => {
    expect(formatRelative(NOW + 60_000, NOW)).toBe("刚刚");
  });
});

describe("todoKeys", () => {
  it("keys by content + occurrence, stable across status flips", () => {
    const a = [{ content: "step one" }, { content: "step two" }, { content: "step one" }];
    const keys = todoKeys(a);
    expect(keys).toEqual(["step one::0", "step two::0", "step one::1"]);
    // Reorder keeps identity with content, not position.
    expect(todoKeys([a[1]!, a[0]!])).toEqual(["step two::0", "step one::0"]);
  });
});

describe("formatTimestamp", () => {
  it("formats M/D HH:MM with zero-padded time", () => {
    expect(formatTimestamp(new Date(2026, 11, 8, 23, 50).getTime())).toBe("12/8 23:50");
    expect(formatTimestamp(new Date(2026, 0, 5, 9, 5).getTime())).toBe("1/5 09:05");
  });
});
