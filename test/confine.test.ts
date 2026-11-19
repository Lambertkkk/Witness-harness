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
