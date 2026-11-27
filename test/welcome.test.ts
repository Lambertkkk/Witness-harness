import { describe, it, expect, beforeEach } from "vitest";
import { renderWelcome, type WelcomeInfo } from "../src/ui/ui.js";
import { setColorEnabled, width } from "../src/ui/theme.js";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

function info(over: Partial<WelcomeInfo> = {}): WelcomeInfo {
  return {
    model: "deepseek-flash",
    provider: "deepseek",
    permissionMode: "workspace-write",
    thinking: true,
    toolCount: 9,
    cwd: "C:\\Users\\me\\work",
    sessionId: "abcd1234",
    skills: [],
    mcp: [],
    recent: [],
    webMode: "builtin",
    ...over,
  };
}

beforeEach(() => setColorEnabled(false));

describe("Welcome screen (ADR 0019)", () => {
  it("answers what/where/what-next in that order", () => {
    const out = renderWelcome(
      info({
        skills: ["code-review", "tdd"],
        mcp: [{ name: "fs", tools: 3 }],
        recent: [
          { id: "aaaa1111", age: "2h" },
          { id: "bbbb2222", age: "1d" },
        ],
      }),
      100,
    )
      .map(strip)
      .join("\n");

    // what: brand + model + permission + thinking
    expect(out).toContain("WITNESS");
    expect(out).toContain("deepseek-flash");
    expect(out).toContain("workspace-write");
    expect(out).toContain("thinking");
    // capability inventory
    expect(out).toContain("tools");
    expect(out).toContain("code-review, tdd");
    expect(out).toContain("fs(3)");
    // where: cwd + session + recent
    expect(out).toContain("C:\\Users\\me\\work");
    expect(out).toContain("session abcd1234");
    expect(out).toContain("aaaa1111 (2h)");
    // what-next
    expect(out).toContain("/help");
    expect(out).toContain("/model");
  });

  it("omits empty skill/mcp rows instead of printing 'none' noise", () => {
    const out = renderWelcome(info({ skills: [], mcp: [] }), 100)
      .map(strip)
      .join("\n");
    expect(out).not.toContain("skills");
    expect(out).not.toContain("mcp");
    // tools always shows, since it is the core capability.
    expect(out).toContain("tools");
  });

  it("explains web=off rather than implying a user choice", () => {
    const off = renderWelcome(info({ webMode: "off" }), 100)
      .map(strip)
      .join("\n");
    expect(off).toContain("unavailable for this model");
    expect(off).not.toMatch(/web\s+off$/m);

    const on = renderWelcome(info({ webMode: "builtin" }), 100)
      .map(strip)
      .join("\n");
    expect(on).toContain("builtin");
  });

  it("uses a left rail and never a closed box or emoji", () => {
    const out = renderWelcome(
      info({ skills: ["s"], mcp: [{ name: "m", tools: 1 }] }),
      100,
    )
      .map(strip)
      .join("\n");
    expect(out).toContain("│");
    for (const c of ["╭", "╮", "╰", "╯", "┌", "┐", "└", "┘"]) {
      expect(out).not.toContain(c);
    }
    expect(out).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("emits no trailing whitespace on any row", () => {
    for (const cols of [60, 100]) {
      const lines = renderWelcome(
        info({ recent: [{ id: "x", age: "1m" }] }),
        cols,
      );
      for (const l of lines) {
        expect(l).toBe(l.replace(/\s+$/, ""));
      }
    }
  });

  it("REGRESSION: degrades to a one-line hint on narrow terminals", () => {
    const lines = renderWelcome(info(), 60).map(strip);
    const joined = lines.join("\n");
    // Compact form drops the descriptions but keeps the command names.
    expect(joined).toContain("/help");
    expect(joined).not.toContain("switch provider");
    // And nothing overflows the terminal.
    for (const l of lines) expect(width(l)).toBeLessThanOrEqual(60);
  });

  it("never overflows a wide terminal either", () => {
    for (const cols of [80, 100, 120]) {
      const lines = renderWelcome(
        info({
          skills: ["a", "b", "c"],
          mcp: [{ name: "server", tools: 4 }],
          recent: [{ id: "abc", age: "3h" }],
        }),
        cols,
      );
      for (const l of lines) expect(width(l)).toBeLessThanOrEqual(cols);
    }
  });
});
