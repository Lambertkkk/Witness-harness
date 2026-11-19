/**
 * ADR 0029 — WSL2 execution channel.
 *
 * On this machine WSL is NOT installed, so the live-path tests skip. What is
 * tested unconditionally is the part that can silently corrupt everything: path
 * translation. A wrong `/mnt/c/...` mapping would make commands run in the wrong
 * directory, which is worse than refusing to run them.
 */
import { describe, it, expect } from "vitest";
import {
  detectWsl,
  toWslPath,
  wslCommand,
  runInWsl,
} from "../src/tools/wsl.js";

describe("toWslPath (ADR 0029)", () => {
  it("maps a drive-letter path to /mnt/<drive>", () => {
    expect(toWslPath("C:\\Users\\me\\proj")).toBe("/mnt/c/Users/me/proj");
  });

  it("lowercases the drive letter", () => {
    expect(toWslPath("D:\\data")).toBe("/mnt/d/data");
  });

  it("converts forward-slash Windows paths too", () => {
    expect(toWslPath("C:/Users/me/proj")).toBe("/mnt/c/Users/me/proj");
  });

  it("passes an existing POSIX path through unchanged", () => {
    expect(toWslPath("/home/me/proj")).toBe("/home/me/proj");
  });

  it("does not mangle a path with spaces", () => {
    expect(toWslPath("C:\\Users\\my name\\p")).toBe("/mnt/c/Users/my name/p");
  });
});

describe("wslCommand (ADR 0029)", () => {
  it("runs the command through bash -lc in the mapped cwd", () => {
    const { file, args } = wslCommand("ls -la", { cwd: "C:\\work" });
    expect(file).toBe("wsl.exe");
    expect(args).toContain("--cd");
    expect(args).toContain("/mnt/c/work");
    expect(args).toContain("bash");
    expect(args.join(" ")).toContain("ls -la");
  });

  it("includes the distro only when one is specified", () => {
    const withD = wslCommand("ls", { cwd: "C:\\w", distro: "Ubuntu" });
    expect(withD.args).toContain("-d");
    expect(withD.args).toContain("Ubuntu");
    const without = wslCommand("ls", { cwd: "C:\\w" });
    expect(without.args).not.toContain("-d");
  });
});

describe("detectWsl (ADR 0029)", () => {
  it("reports a reason instead of throwing when WSL is absent", () => {
    const info = detectWsl(true);
    expect(typeof info.available).toBe("boolean");
    if (!info.available) {
      expect(info.reason).toBeTruthy();
    } else {
      expect(info.distro).toBeTruthy();
    }
  });

  it("caches the probe so it does not run per command", () => {
    // Same object identity on the second call proves no re-probe happened.
    const a = detectWsl();
    const b = detectWsl();
    expect(a).toBe(b);
  });
});

const wslReady = detectWsl().available;

describe.skipIf(!wslReady)("runInWsl live (ADR 0029)", () => {
  it("executes a command and returns its stdout", async () => {
    const r = await runInWsl("echo wsl-ok", {
      cwd: process.cwd(),
      distro: detectWsl().distro,
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("wsl-ok");
  });

  it("surfaces a non-zero exit code", async () => {
    const r = await runInWsl("exit 3", {
      cwd: process.cwd(),
      distro: detectWsl().distro,
    });
    expect(r.code).toBe(3);
  });
});
