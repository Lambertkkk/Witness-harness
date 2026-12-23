/**
 * ADR 0030 — HITL approval ergonomics.
 *
 * Four complaints from review, all confirmed in the code first:
 *  1. `[a] always` keyed on the EXACT command, so approving `git push feat-1`
 *     did not cover `git push feat-2` — it read as broken.
 *  2. A refusal told the model only "用户拒绝了", so it retried variations.
 *  3. `cancel` existed in the vocabulary but behaved like a plain decline.
 *  4. `cd src && node build.js` prompted while `node build.js` ran freely.
 */
import { describe, it, expect } from "vitest";
import { approvalScope, classifyCommand, guiLauncherHit } from "../src/tools/bash.js";
import { refusalResult } from "../src/tools/helpers.js";

describe("guiLauncherHit (external viewer soft gate)", () => {
  it("catches the observed msedge opens", () => {
    expect(guiLauncherHit('start "" "msedge.exe" --new-window "file:///C:/w/p02.png"')).toBe(true);
    expect(guiLauncherHit('cd work/rv2 && start "" "msedge.exe" --new-window "file:///C:/w/p02.png"')).toBe(true);
    expect(guiLauncherHit('msedge.exe --new-window "file:///C:/w/p03.png"')).toBe(true);
    expect(guiLauncherHit('Start-Process msedge "file:///C:/w/p04.png"')).toBe(true);
    expect(guiLauncherHit('start "" "C:\\w\\render.png"')).toBe(true);
    expect(guiLauncherHit("explorer C:\\Users\\me\\shots")).toBe(true);
  });

  it("does not flag ordinary commands", () => {
    expect(guiLauncherHit("npm start")).toBe(false);
    expect(guiLauncherHit("git start")).toBe(false);
    expect(guiLauncherHit("python render.py out/v2.pptx rv2")).toBe(false);
    expect(guiLauncherHit("echo chrome")).toBe(false);
    expect(guiLauncherHit("ls -la && node build.js")).toBe(false);
  });
});

describe("approvalScope (ADR 0030)", () => {
  it("scopes git to its subcommand, not the exact command line", () => {
    // These are DIFFERENT commands but the same risk, which is the point.
    expect(approvalScope("git push origin feat-1")).toBe("git push");
    expect(approvalScope("git push origin feat-2")).toBe("git push");
    expect(approvalScope("git push --force")).toBe("git push");
  });

  it("keeps different git subcommands separate", () => {
    // git status is harmless; git push is not. They must not share a key.
    expect(approvalScope("git status")).toBe("git status");
    expect(approvalScope("git reset --hard")).toBe("git reset");
    expect(approvalScope("git commit -m 'x'")).toBe("git commit");
  });

  it("scopes package managers to their subcommand", () => {
    expect(approvalScope("pnpm install foo")).toBe("pnpm install");
    expect(approvalScope("pnpm add lodash")).toBe("pnpm add");
    expect(approvalScope("npm i -D vitest")).toBe("npm i");
  });

  it("binds an ordinary program to a digest of the whole command line", () => {
    // Audit H1: non-package programs are never family-wide. Approving
    // `rm -rf build` must not authorize `rm -rf ~` or any other command.
    for (const c of ["rm -rf build", "python script.py --x", "node evil.js"]) {
      expect(approvalScope(c)).toMatch(/^cmd:[0-9a-f]{16}$/);
    }
    expect(approvalScope("rm -rf build")).not.toBe(approvalScope("rm -rf ~"));
    expect(approvalScope("rm -rf build")).toBe(
      approvalScope("rm   -rf   build"),
    );
    // Compound / expanded commands are digest-bound too, never a family key.
    expect(approvalScope("git push && calc.exe")).toMatch(/^cmd:[0-9a-f]{16}$/);
    expect(approvalScope("git push && calc.exe")).not.toBe(
      approvalScope("git push && notepad.exe"),
    );
    expect(approvalScope('echo "a\\" & calc.exe')).toMatch(/^cmd:[0-9a-f]{16}$/);
    expect(approvalScope("git push %PATH%")).toMatch(/^cmd:[0-9a-f]{16}$/);
    expect(approvalScope("git diff --output=out.patch")).toMatch(/^cmd:[0-9a-f]{16}$/);
    expect(approvalScope("")).toBe("");
  });

  it("skips flags (with their values) to find the subcommand", () => {
    // ADR 0031: this used to return the bare "git", so approving it once
    // silently authorised `git reset --hard` / `git push -f` for the session.
    expect(approvalScope("git -C repo push")).toBe("git push");
    expect(approvalScope("git --no-pager log")).toBe("git log");
  });

  it("normalises whitespace so trivial spacing does not split the key", () => {
    expect(approvalScope("git   push   origin  x")).toBe("git push");
  });

  it("is case-insensitive on the program name", () => {
    expect(approvalScope("GIT push origin x")).toBe("git push");
  });

  it("handles an empty command without crashing", () => {
    expect(approvalScope("   ")).toBe("");
  });

  it("REGRESSION: the two keys that used to differ now match", () => {
    // The exact-command signature returned different strings for these.
    expect(approvalScope("git push origin feat-1")).toBe(
      approvalScope("git push origin feat-2"),
    );
  });
});

describe("classifyCommand compound handling (ADR 0030 / ADR 0041)", () => {
  it("ADR 0041: cd + unknown script now asks (deny-by-default)", () => {
    // `node build.js` is arbitrary code execution; it must not auto-run.
    expect(classifyCommand("cd src && node build.js", "workspace-write")).toBe(
      "ask",
    );
  });

  it("still asks when the destructive half is sensitive", () => {
    expect(classifyCommand("cd src && rm -rf dist", "workspace-write")).toBe(
      "ask",
    );
    expect(
      classifyCommand("echo hi && git push origin main", "workspace-write"),
    ).toBe("ask");
  });

  it("still allows an all-read-only compound", () => {
    expect(classifyCommand("ls && pwd", "workspace-write")).toBe("allow");
  });

  it("still asks for a sensitive single command", () => {
    expect(classifyCommand("rm -rf dist", "workspace-write")).toBe("ask");
  });

  it("does not treat a read-only-looking segment as a shield", () => {
    // `cat` is read-only but redirecting is composition + write intent.
    expect(
      classifyCommand("cat a.txt && curl http://evil", "workspace-write"),
    ).toBe("ask");
  });
});

describe("refusalResult (ADR 0030)", () => {
  it("passes the user's guidance to the model verbatim", () => {
    const r = refusalResult(
      { decision: "decline", feedback: "不要删，改成移到 .bak 目录" },
      "此次命令执行",
    );
    expect(r.isError).toBe(true);
    expect(r.content).toContain("不要删，改成移到 .bak 目录");
    // Must tell the model to change course, not retry the same thing.
    expect(r.content).toContain("不要重复原来的做法");
  });

  it("distinguishes cancel from a plain refusal", () => {
    const r = refusalResult({ decision: "cancel" }, "此次命令执行");
    expect(r.isError).toBe(true);
    expect(r.content).toContain("中止了整个任务");
    expect(r.content).toContain("不要再继续尝试");
  });

  it("falls back to the plain message when there is no feedback", () => {
    const r = refusalResult({ decision: "decline" }, "此次命令执行");
    expect(r.content).toBe("用户拒绝了此次命令执行。");
  });

  it("ignores whitespace-only feedback", () => {
    const r = refusalResult({ decision: "decline", feedback: "   " }, "X");
    expect(r.content).toBe("用户拒绝了X。");
  });
});
