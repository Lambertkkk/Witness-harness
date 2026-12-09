import { describe, expect, it } from "vitest";
import { normalizePreviewUrl, PROBE_PORTS } from "./preview";

describe("normalizePreviewUrl", () => {
  it("turns a bare port into a localhost URL", () => {
    expect(normalizePreviewUrl("3000")).toBe("http://127.0.0.1:3000/");
  });

  it("adds http:// to host:port input", () => {
    expect(normalizePreviewUrl("127.0.0.1:5173")).toBe("http://127.0.0.1:5173/");
  });

  it("keeps an explicit scheme and path", () => {
    expect(normalizePreviewUrl("http://localhost:3000/app")).toBe(
      "http://localhost:3000/app",
    );
    expect(normalizePreviewUrl("https://example.com")).toBe("https://example.com/");
  });

  it("rejects empty and invalid input", () => {
    expect(normalizePreviewUrl("")).toBeUndefined();
    expect(normalizePreviewUrl("   ")).toBeUndefined();
    expect(normalizePreviewUrl("http://")).toBeUndefined();
  });

  it("probes the usual Vite/Next ports first", () => {
    expect(PROBE_PORTS.slice(0, 4)).toEqual([5173, 5174, 3000, 4173]);
  });
});
