/**
 * ADR 0029 — `confinePath` must not be bypassable via a symlinked directory.
 *
 * The check canonicalises the target with realpathSync only when the target
 * ALREADY EXISTS. For a file that does not exist yet — exactly the case for
 * write_file — the symlink is never resolved, so `workspace/link/new.txt` looks
 * like it is inside the workspace while the OS actually writes to the link's
 * target.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confinePath } from "../src/tools/helpers.js";
import { lineDiffStats } from "../src/tools/filesystem.js";
import { loadConfig } from "../src/core/config.js";
import type { Config } from "../src/core/types.js";

let root = "";
let workspace = "";
let outside = "";
let cfg: Config;
let linkable = true;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lh-confine-"));
  workspace = join(root, "ws");
  outside = join(root, "outside");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(outside, { recursive: true });
  cfg = loadConfig({
    cwd: workspace,
    workspaceRoot: workspace,
    apiKey: "sk-test",
  } as unknown as Partial<Config>);

  // Directory symlinks need Developer Mode or admin on Windows; fall back to a
  // junction, which needs neither.
  try {
    symlinkSync(outside, join(workspace, "link"), "junction");
  } catch {
    try {
      symlinkSync(outside, join(workspace, "link"), "dir");
    } catch {
      linkable = false;
    }
  }
});

afterEach(() => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    /* lock */
  }
});

describe("confinePath symlink containment (ADR 0029)", () => {
  it("REGRESSION: a not-yet-existing file under a symlinked dir is rejected", () => {
    if (!linkable) return; // environment cannot create links
    // `link` -> outside. The file does not exist yet, which is precisely the
    // case the old code failed to canonicalise.
    const target = join("link", "new.txt");
    expect(() => confinePath(target, cfg)).toThrow(/越界|sandbox/);
  });

  it("REGRESSION: an existing file reached through a symlink is rejected", () => {
    if (!linkable) return;
    writeFileSync(join(outside, "existing.txt"), "secret", "utf8");
    expect(() => confinePath(join("link", "existing.txt"), cfg)).toThrow(
      /越界|sandbox/,
    );
  });

  it("still allows ordinary paths inside the workspace", () => {
    expect(() => confinePath(join("sub", "ok.txt"), cfg)).not.toThrow();
    expect(() => confinePath("plain.txt", cfg)).not.toThrow();
  });

  it("still rejects a plain ../ escape", () => {
    expect(() => confinePath(join("..", "outside", "x.txt"), cfg)).toThrow(
      /越界|sandbox/,
    );
  });

  it("trusted tier: reads under extraReadRoots pass, writes still confined", () => {
    const skillDir = join(outside, "skills", "ppt-master");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "# skill", "utf8");
    const trusted: Config = {
      ...cfg,
      sandboxMode: "trusted",
      extraReadRoots: [skillDir],
    };
    // The packaged-app bug: SKILL.md lives outside the workspace.
    expect(() =>
      confinePath(join(skillDir, "SKILL.md"), trusted, { mustExist: true, readOnly: true }),
    ).not.toThrow();
    // Same path without readOnly (a write) stays confined.
    expect(() => confinePath(join(skillDir, "SKILL.md"), trusted)).toThrow(/越界|sandbox/);
    // Non-listed outside dirs stay confined even for reads.
    expect(() =>
      confinePath(join(outside, "other.txt"), trusted, { readOnly: true }),
    ).toThrow(/越界|sandbox/);
  });

  it("off tier: outside paths pass, credential files stay blocked", () => {
    const off: Config = { ...cfg, sandboxMode: "off" };
    expect(() => confinePath(join(outside, "x.txt"), off)).not.toThrow();
    writeFileSync(join(outside, ".env"), "SECRET=1", "utf8");
    expect(() => confinePath(join(outside, ".env"), off, { readOnly: true })).toThrow(
      /敏感凭据/,
    );
  });

  it("lineDiffStats: new files are all additions, edits count both sides", () => {
    expect(lineDiffStats("", "a\nb\nc")).toEqual({ linesAdded: 3, linesRemoved: 0 });
    expect(lineDiffStats("a\nb\nc", "a\nx\nc\nd")).toEqual({
      linesAdded: 2,
      linesRemoved: 1,
    });
    expect(lineDiffStats("same\nsame", "same\nsame")).toEqual({
      linesAdded: 0,
      linesRemoved: 0,
    });
  });

  it("REGRESSION: does not actually write outside the workspace", () => {
    if (!linkable) return;
    // The real harm: a write the guard approved landing outside. After the fix
    // the guard refuses outright, so nothing can be written at all.
    let abs: string | undefined;
    try {
      abs = confinePath(join("link", "escaped.txt"), cfg);
    } catch {
      /* rejected — this is the expected outcome */
    }
    if (abs) writeFileSync(abs, "pwned", "utf8");
    expect(existsSync(join(outside, "escaped.txt"))).toBe(false);
  });
});
