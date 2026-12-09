import { describe, expect, it } from "vitest";
import { formatRelative, formatTimestamp } from "./format";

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

describe("formatTimestamp", () => {
  it("formats M/D HH:MM with zero-padded time", () => {
    expect(formatTimestamp(new Date(2026, 11, 8, 23, 50).getTime())).toBe("12/8 23:50");
    expect(formatTimestamp(new Date(2026, 0, 5, 9, 5).getTime())).toBe("1/5 09:05");
  });
});
