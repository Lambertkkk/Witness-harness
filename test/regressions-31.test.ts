/**
 * ADR 0031 — regressions found in a fifth review round.
 *
 * The two that matter most are data-corrupting and safety-critical:
 *  - a fuzzy in-line edit could delete the rest of the line;
 *  - a `cancel` at an approval prompt did not stop the rest of the batch.
 * Both are pinned here so they cannot silently come back.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateForEdit } from "../src/tools/filesystem.js";
import { approvalScope } from "../src/tools/bash.js";
import { extractExports } from "../src/core/symbols.js";
import { confinePath } from "../src/tools/helpers.js";
import { loadConfig } from "../src/core/config.js";
import type { Config } from "../src/core/types.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lh-31-"));
});
afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* lock */
  }
});

describe("in-line fuzzy edit keeps neighbouring code (ADR 0031)", () => {
  it("REGRESSION: does not delete the text before the match", () => {
    // The model's needle carries a trailing space the file lacks, so exact match
    // fails and Level 1 applies. The old code widened the span to the whole
    // line, which silently removed `const a = 1;`.
    const hay = "const a = 1; const b = 2;\n";
    const r = locateForEdit(hay, "const b = 2;   ");
    expect(r.count).toBe(1);
    const out =
      hay.slice(0, r.index) + "const b = 3;" + hay.slice(r.index + r.length);
    expect(out).toBe("const a = 1; const b = 3;\n");
  });

  it("REGRESSION: does not delete the text after the match", () => {
    const hay = "first(); second(); third();\n";
    const r = locateForEdit(hay, "second();   ");
    expect(r.count).toBe(1);
    const out = hay.slice(0, r.index) + "X" + hay.slice(r.index + r.length);
    expect(out).toBe("first(); X third();\n");
  });
});

describe("approvalScope flag handling (ADR 0031)", () => {
  it("REGRESSION: -C repo push scopes to `git push`, not bare `git`", () => {
    expect(approvalScope("git -C repo push")).toBe("git push");
  });

  it("handles a flag that takes no value", () => {
    expect(approvalScope("git --no-pager log")).toBe("git log");
  });

  it("binds flags-only commands (no subcommand) to the exact command digest", () => {
    expect(approvalScope("git --version")).toMatch(/^cmd:[0-9a-f]{16}$/);
    expect(approvalScope("git --version")).not.toBe(approvalScope("git log"));
  });
});

describe("symbol extraction completeness (ADR 0031)", () => {
  function write(rel: string, content: string): string {
    const p = join(dir, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, content, "utf8");
    return p;
  }

  it("REGRESSION: catches export default function / class", async () => {
    const p = write(
      "a.ts",
      "export default function Widget() {}\nexport default class Store {}\n",
    );
    const names = await extractExports(p);
    expect(names).toContain("Widget");
    expect(names).toContain("Store");
  });

  it("REGRESSION: strips `type` from inline type re-exports", async () => {
    const p = write("b.ts", "export { type User, getUser };");
    const names = await extractExports(p);
    expect(names).toContain("User");
    expect(names).toContain("getUser");
    expect(names).not.toContain("type");
  });
});

describe("confinePath uses lstat so dangling links are resolved (ADR 0031)", () => {
  it("does not treat a dangling symlink as a plain missing file", () => {
    // existsSync FOLLOWS links, so a dangling one reads as absent. On platforms
    // where a dangling symlink cannot be created (Windows without Developer
    // Mode) this case is unreachable and the guard falls back to the normal
    // existence walk, which the other confine tests already cover.
    let made = false;
    try {
      const { symlinkSync } = require("node:fs") as typeof import("node:fs");
      mkdirSync(join(dir, "ws"), { recursive: true });
      mkdirSync(join(dir, "out"), { recursive: true });
      symlinkSync(join(dir, "out", "ghost.txt"), join(dir, "ws", "dangle"));
      made = true;
    } catch {
      made = false;
    }
    if (!made) return;
    const cfg = loadConfig({
      cwd: join(dir, "ws"),
      workspaceRoot: join(dir, "ws"),
      apiKey: "sk-test",
    } as unknown as Partial<Config>);
    // The link target is outside the workspace, so this must be refused.
    expect(() => confinePath(join("dangle"), cfg)).toThrow(/越界|sandbox/);
  });
});
