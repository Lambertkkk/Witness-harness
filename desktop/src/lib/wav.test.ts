import { describe, expect, it } from "vitest";
import { encodeWavPcm16 } from "./wav";

describe("encodeWavPcm16", () => {
  it("writes a valid 44-byte PCM WAV header and clamps samples", () => {
    const buf = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 2, -2]), 16_000);
    const view = new DataView(buf);
    const str = (off: number, len: number) =>
      Array.from({ length: len }, (_, i) => String.fromCharCode(view.getUint8(off + i))).join("");
    expect(str(0, 4)).toBe("RIFF");
    expect(str(8, 4)).toBe("WAVE");
    expect(str(12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(str(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(10);
    expect(buf.byteLength).toBe(54);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(Math.round(0.5 * 32767));
    expect(view.getInt16(48, true)).toBe(Math.round(-0.5 * 32767));
    expect(view.getInt16(50, true)).toBe(32767); // clamped 2 → 1
    expect(view.getInt16(52, true)).toBe(-32768 + 1); // clamped -2 → -1 (≈-32767)
  });

  it("handles empty input", () => {
    const buf = encodeWavPcm16(new Float32Array(0));
    expect(buf.byteLength).toBe(44);
  });
});
