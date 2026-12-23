import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  utimesSync,
  rmSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.js";
import {
  approvalScope,
  classifyCommand,
  splitShellSegments,
  hasUnquotedRedirect,
  buildBashTool,
} from "../src/tools/bash.js";
import { buildExploreTools } from "../src/tools/index.js";
import { buildRunScriptTool } from "../src/tools/runscript.js";
import { buildFilesystemTools } from "../src/tools/filesystem.js";
import { buildBrowserTools } from "../src/tools/browser.js";
import { isSensitiveFilePath, makeToolContext } from "../src/tools/helpers.js";
import {
  ApprovalPolicy,
  approvalPolicyFile,
  approvalKey,
} from "../src/server/approval-policy.js";
import {
  readWorkspaceFile,
  writeWorkspaceFile,
  searchWorkspaceFiles,
} from "../src/server/file-search.js";
import { resolveAuthFile } from "../src/server/extensions.js";
import {
  trustWorkspaceMcp,
  readTrustedMcpWorkspaces,
  trustedMcpWorkspacesFile,
} from "../src/core/mcp.js";
import type { Config, ToolContext, ToolResult } from "../src/core/types.js";

const isWin = process.platform === "win32";

function cfgFor(dir: string): Config {
  return loadConfig({
    apiKey: "sk-test",
    cwd: dir,
    workspaceRoot: dir,
    sessionsDir: join(dir, ".harness", "sessions"),
    instructionFiles: [],
  });
}

describe("Audit 2026-12-22 fixes", () => {
  let dir = "";
  let savedHome: string | undefined;
  let savedProfile: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-audit2-"));
    savedHome = process.env.HOME;
    savedProfile = process.env.USERPROFILE;
    const fakeHome = join(dir, "home");
    mkdirSync(fakeHome, { recursive: true });
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
  });

  afterEach(() => {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  describe("H1 — remembered approvals never widen", () => {
    it("binds compound/expanded commands to whole-line digests, not family keys", () => {
      expect(approvalScope("git push origin feat")).toBe("git push");
      expect(approvalScope("git status --short")).toBe("git status");
      for (const c of [
        "git push && calc.exe",
        "git push; del x",
        "npm run build && del x",
        'git push "x" & calc',
        "git push %PATH%",
        "git push !X!",
        "git push ^& calc",
        "git push | more",
        "git push > out.txt",
        "rm -rf build",
        "node -e 1",
        "python x.py",
        "powershell -c dir",
        "cmd /c ver",
        "git diff --output=out.patch",
        "git push origin main extra",
      ]) {
        // Simple git subcommand with extra positional args still scopes to
        // `git push`; only genuinely unsafe syntax must become a digest.
        const scope = approvalScope(c);
        if (c === "git push origin main extra") {
          expect(scope).toBe("git push");
        } else {
          expect(scope, c).toMatch(/^cmd:[0-9a-f]{16}$/);
        }
      }
      expect(approvalScope("git push && calc.exe")).not.toBe(
        approvalScope("git push && notepad.exe"),
      );
      expect(approvalScope("rm -rf build")).not.toBe(approvalScope("rm -rf /"));
    });

    it("refuses unscoped bash rules and scopes policy files per workspace", () => {
      const a = mkdtempSync(join(dir, "ws-a-"));
      const b = mkdtempSync(join(dir, "ws-b-"));
      const fileA = approvalPolicyFile(a);
      const fileB = approvalPolicyFile(b);
      expect(fileA).not.toBe(fileB);
      expect(fileA.startsWith(a)).toBe(false); // never inside any workspace
      expect(fileA.startsWith(b)).toBe(false);
      expect(fileA.toLowerCase().startsWith(homedir().toLowerCase())).toBe(true);

      const policy = new ApprovalPolicy(fileA);
      policy.remember("bash", "执行命令：git status", undefined);
      expect(policy.allows("bash", "执行命令：git status")).toBe(false);
      expect(policy.list()).toHaveLength(0);
      expect(policy.allows("bash", "执行命令：git status", "git status")).toBe(false);

      policy.remember("bash", "执行命令：git status", "git status");
      expect(policy.allows("bash", "执行命令：git status", "git status")).toBe(true);
      expect(policy.allows("bash", "执行命令：git push", "git push")).toBe(false);

      // Unscoped bash key is a unique digest, never the legacy first word.
      expect(approvalKey("bash", "执行命令：git status").key).toMatch(
        /^bash:unscoped:[0-9a-f]{16}$/,
      );
      // Persisted rule records the original prompt for the settings UI.
      expect(policy.list()[0]!.reason).toContain("git status");
    });
  });

  describe("H2 — cmd.exe quoting/expansion semantics on Windows", () => {
    it("treats \\\" as a quote terminator and \\> as redirect on win32", () => {
      const segs = splitShellSegments('echo "a\\" & calc.exe');
      const redir = hasUnquotedRedirect('echo "a\\" > out.txt');
      const backslashRedirect = hasUnquotedRedirect("echo foo \\> bar");
      const cls = classifyCommand('echo "a\\" & calc.exe', "workspace-write");
      if (isWin) {
        expect(segs.length).toBe(2);
        expect(segs[1]).toContain("calc.exe");
        expect(redir).toBe(true);
        expect(backslashRedirect).toBe(true);
        expect(cls).toBe("ask");
        expect(classifyCommand('echo "a\\" & calc.exe', "read-only")).toBe("deny");
      } else {
        expect(redir).toBe(false);
        expect(backslashRedirect).toBe(false);
      }
    });

    it("does not auto-allow %VAR% / !VAR! / ^ escapes on Windows", () => {
      if (isWin) {
        expect(classifyCommand("echo %PATH%", "workspace-write")).toBe("ask");
        expect(classifyCommand("echo %PATH%", "read-only")).toBe("deny");
        expect(classifyCommand("echo ^& calc.exe", "workspace-write")).toBe("ask");
      }
      expect(classifyCommand("echo hello world", "workspace-write")).toBe("allow");
    });

    it("classifies LOLBins and inline interpreters as sensitive/ask", () => {
      for (const c of [
        "wscript evil.js",
        "cscript evil.js",
        "msiexec /i x.msi",
        "regsvr32 /s x.dll",
        "rundll32 x.dll,Entry",
        "wmic process call create calc",
        "powershell -c dir",
        "pwsh -c dir",
        "node evil.js",
        "python evil.py",
        "cmd /c calc",
      ]) {
        expect(classifyCommand(c, "workspace-write"), c).toBe("ask");
      }
    });
  });

  describe("H3 — explore sub-agent has no shell; read-only wrapper is defense in depth", () => {
    it("explore toolset excludes bash and every execute/write tool", () => {
      const cfg = cfgFor(dir);
      const names = buildExploreTools(cfg).map((t) => t.name).sort();
      expect(names).toEqual(["glob", "grep", "list_dir", "read_file"]);
    });

    it("read-only bash wrapper refuses escapes, credential reads and mutating flags", async () => {
      const cfg = cfgFor(dir);
      const bash = buildBashTool(cfg, { readOnly: true });
      const ctx = makeToolContext(
        cfg,
        new AbortController().signal,
        async () => ({ decision: "accept" as const }),
      );
      const denied = [
        "rm -rf x",
        "git push",
        "git branch newref",
        "git branch -D old",
        "git diff --output=out.patch",
        "git diff --no-index a b",
        "git diff --ext-diff",
        "git show --textconv HEAD",
        "rg --pre ./hook.sh foo",
        "grep --pre=./hook.sh foo .",
        "find . -execdir calc.exe ;",
        "find . -ok calc.exe ;",
        "find . -fprint out.txt",
        "cat ~/.ssh/id_rsa",
        "cat ~/.aws/credentials",
        "cat ~/.git-credentials",
        "cat .npmrc",
        "cat .pypirc",
        "cat .netrc",
        "cat .claude.json",
        "cat .env",
        "cat C:\\Windows\\win.ini",
        "cat /etc/passwd",
        "cat ..\\secret.txt",
        "cat .harness/sessions/x.jsonl",
        "echo %PATH%",
        "echo hi > out.txt",
        "echo hi & calc.exe",
      ];
      for (const c of denied) {
        const r = await bash.execute({ command: c }, ctx);
        expect(r.isError, c).toBe(true);
      }
    });

    it("read-only bash wrapper still allows genuine read-only commands", async () => {
      const cfg = cfgFor(dir);
      const bash = buildBashTool(cfg, { readOnly: true });
      const ctx = makeToolContext(
        cfg,
        new AbortController().signal,
        async () => ({ decision: "accept" as const }),
      );
      const r = await bash.execute({ command: "echo read-only-ok" }, ctx);
      expect(r.isError).toBeFalsy();
      expect(r.content).toContain("read-only-ok");
      for (const c of [
        "git status --short",
        "git log --oneline -5",
        "git branch -a",
        "git diff --stat",
        "ls -la",
      ]) {
        expect(classifyCommand(c, "read-only"), c).toBe("allow");
      }
      expect(classifyCommand("cat .env.example", "read-only")).toBe("allow");
    });
  });

  describe("H4 — run_script: content+args scope, full preview, temp staging", () => {
    function ctxRecorder(
      cfg: Config,
      decision: "accept" | "deny" = "deny",
    ): { ctx: ToolContext; calls: { reason: string; scope?: string }[] } {
      const calls: { reason: string; scope?: string }[] = [];
      const ctx = makeToolContext(
        cfg,
        new AbortController().signal,
        async (reason: string, opts?: { scope?: string }) => {
          calls.push({ reason, scope: opts?.scope });
          return { decision } as never;
        },
      );
      return { ctx, calls };
    }

    it("binds every script to language+code+args and shows the whole script", async () => {
      const cfg = cfgFor(dir);
      const tool = buildRunScriptTool(cfg);
      const marker = "/*MIDDLE_PAYLOAD_MARKER*/";
      const code = `const a = 1;\n${"// filler line\n".repeat(400)}${marker}\nconsole.log(a);\n`;
      const r1 = ctxRecorder(cfg, "deny");
      const res = await tool.execute({ language: "js", code, args: "one" }, r1.ctx);
      expect(res.isError).toBe(true); // user denied
      expect(r1.calls).toHaveLength(1);
      // The complete source (including the middle marker) is in the prompt,
      // and there is no head/tail elision.
      expect(r1.calls[0]!.reason).toContain(marker);
      expect(r1.calls[0]!.reason).not.toContain("中间省略");
      const scope1 = r1.calls[0]!.scope!;
      expect(scope1).toMatch(/^script:node:[0-9a-f]{16}$/);

      const r2 = ctxRecorder(cfg, "deny");
      await tool.execute({ language: "js", code, args: "two" }, r2.ctx);
      expect(r2.calls[0]!.scope).not.toBe(scope1); // args are bound too

      const r3 = ctxRecorder(cfg, "deny");
      await tool.execute({ language: "py", code, args: "one" }, r3.ctx);
      expect(r3.calls[0]!.scope).toMatch(/^script:python:[0-9a-f]{16}$/);

      // Even a "safe" script no longer remembers per language.
      const r4 = ctxRecorder(cfg, "deny");
      await tool.execute({ language: "js", code: `console.log("x")` }, r4.ctx);
      expect(r4.calls[0]!.scope).toMatch(/^script:node:[0-9a-f]{16}$/);
    });

    it("flags hidden dangerous APIs in the approval prompt", async () => {
      const cfg = cfgFor(dir);
      const tool = buildRunScriptTool(cfg);
      for (const code of [
        `const m = process.getBuiltinModule("fs");`,
        `const s = globalThis["process"];`,
        `const f = (function(){}).constructor("return this")();`,
        `const cp = require("node:child_process");`,
      ]) {
        const rec = ctxRecorder(cfg, "deny");
        await tool.execute({ language: "js", code }, rec.ctx);
        expect(rec.calls[0]!.reason, code).toContain("含危险操作特征");
      }
    });

    it("runs an accepted script with argv and cleans its temp directory", async () => {
      const cfg = cfgFor(dir);
      const tool = buildRunScriptTool(cfg);
      const before = new Set(
        (await import("node:fs")).readdirSync(tmpdir()).filter((n) => n.startsWith("witness-run-")),
      );
      const rec = ctxRecorder(cfg, "accept");
      const res = await tool.execute(
        {
          language: "js",
          code: `console.log("argv:" + process.argv.slice(2).join("|"));`,
          args: `"hello world" tail`,
        },
        rec.ctx,
      );
      expect(res.isError).toBeFalsy();
      expect(res.content).toContain("argv:hello world|tail");
      const after = (await import("node:fs"))
        .readdirSync(tmpdir())
        .filter((n) => n.startsWith("witness-run-") && !before.has(n));
      expect(after).toEqual([]);
    });
  });

  describe("M1 — harness runtime files are not model-writable", () => {
    it("refuses write_file/edit_file under .harness/", async () => {
      const cfg = cfgFor(dir);
      const tools = Object.fromEntries(
        buildFilesystemTools(cfg).map((t) => [t.name, t]),
      );
      const ctx = makeToolContext(
        cfg,
        new AbortController().signal,
        async () => ({ decision: "accept" as const }),
      );
      for (const target of [
        ".harness/computer-actions.py",
        ".harness/scripts/x.js",
        ".harness/spill/x.txt",
        ".harness/sessions/fake.jsonl",
        ".harness/approval-rules.json",
      ]) {
        const r = await tools["write_file"]!.execute(
          { path: target, content: "pwn" },
          ctx,
        );
        expect(r.isError, target).toBe(true);
        expect(r.content).toContain(".harness");
      }
      mkdirSync(join(dir, ".harness"), { recursive: true });
      writeFileSync(join(dir, ".harness", "computer-actions.py"), "print(1)\n", "utf8");
      const e = await tools["edit_file"]!.execute(
        {
          path: ".harness/computer-actions.py",
          old_string: "print(1)",
          new_string: "print(2)",
        },
        ctx,
      );
      expect(e.isError).toBe(true);
    });

    it("normal workspace writes are unaffected", async () => {
      const cfg = cfgFor(dir);
      const tools = Object.fromEntries(
        buildFilesystemTools(cfg).map((t) => [t.name, t]),
      );
      const ctx = makeToolContext(
        cfg,
        new AbortController().signal,
        async () => ({ decision: "accept" as const }),
      );
      const r = await tools["write_file"]!.execute(
        { path: "src/hello.ts", content: "export const x = 1;\n" },
        ctx,
      );
      expect(r.isError).toBeFalsy();
      expect(readFileSync(join(dir, "src/hello.ts"), "utf8")).toContain("export const x");
    });
  });

  describe("M2 — browser navigation: CIDR/schemes/fail-closed/scoped approvals", () => {
    function browserFixture(mode = "workspace-write", decision: "accept" | "deny" = "accept") {
      const ops: { op: string; args?: Record<string, unknown> }[] = [];
      const asked: { reason: string; scope?: string }[] = [];
      const control = async (op: string, args?: Record<string, unknown>) => {
        ops.push({ op, args });
        return { url: "https://example.com/", title: "T", text: "", elements: [] };
      };
      const ctx = {
        permissionMode: mode,
        askApproval: async (reason: string, opts?: { scope?: string }) => {
          asked.push({ reason, scope: opts?.scope });
          return { decision };
        },
      } as unknown as ToolContext;
      const nav = buildBrowserTools(control, { workspaceRoot: dir }).find(
        (t) => t.name === "browser_navigate",
      )!;
      return { nav, ops, asked, ctx };
    }

    it("gates all private/special IPv4 and IPv6 ranges with allowPrivate=true", async () => {
      const targets = [
        "http://127.0.0.1:8080/a",
        "http://10.0.0.1/",
        "http://172.16.0.1/",
        "http://172.31.255.255/",
        "http://192.168.1.1/",
        "http://169.254.169.254/latest/meta-data",
        "http://100.64.0.1/",
        "http://100.127.255.254/",
        "http://192.0.0.1/",
        "http://198.18.0.1/",
        "http://198.51.100.1/",
        "http://203.0.113.1/",
        "http://192.0.2.1/",
        "http://240.0.0.1/",
        "http://255.255.255.255/",
        "http://0.0.0.0/",
        "http://2130706433/", // inet_aton 127.0.0.1
        "http://0x7f.1/",
        "http://[::1]/",
        "http://[::]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:7f00:1]/",
        "http://[64:ff9b::7f00:1]/",
        "http://[2002:7f00:1::]/",
        "http://[2001::1]/",
        "http://[fc00::1]/",
        "http://[fd12:3456::1]/",
        "http://[fe80::1]/",
        "http://[fec0::1]/",
        "http://[ff02::1]/",
        "http://localhost/",
        "http://foo.localhost/",
        "http://printer.local/",
      ];
      for (const url of targets) {
        const f = browserFixture();
        const r = await f.nav.execute({ url }, f.ctx);
        expect(r.isError, url).toBeFalsy();
        expect(f.asked.length, url).toBe(1);
        expect(f.asked[0]!.scope, url).toMatch(/^navigate:private:[0-9a-f]{16}$/);
        expect(f.ops[0]!.args?.["allowPrivate"], url).toBe(true);
      }
    });

    it("public literal IPs need no gate and pass allowPrivate=false", async () => {
      for (const url of ["https://8.8.8.8/", "https://1.1.1.1/", "http://[2606:4700:4700::1111]/"]) {
        const f = browserFixture();
        const r = await f.nav.execute({ url }, f.ctx);
        expect(r.isError, url).toBeFalsy();
        expect(f.asked, url).toHaveLength(0);
        expect(f.ops[0]!.args?.["allowPrivate"], url).toBe(false);
      }
    });

    it("scopes remembered private approvals to the exact URL (host+port+path)", async () => {
      const a = browserFixture();
      await a.nav.execute({ url: "http://127.0.0.1:8080/a" }, a.ctx);
      const b = browserFixture();
      await b.nav.execute({ url: "http://127.0.0.1:9090/a" }, b.ctx);
      const c = browserFixture();
      await c.nav.execute({ url: "http://127.0.0.1:8080/b" }, c.ctx);
      const d = browserFixture();
      await d.nav.execute({ url: "http://127.0.0.1:8080/a" }, d.ctx);
      expect(a.asked[0]!.scope).not.toBe(b.asked[0]!.scope);
      expect(a.asked[0]!.scope).not.toBe(c.asked[0]!.scope);
      expect(a.asked[0]!.scope).toBe(d.asked[0]!.scope);
    });

    it("refuses data:/javascript:/blob:/about: schemes and gates file: URLs", async () => {
      for (const url of [
        "data:text/html,<script>alert(1)</script>",
        "javascript:alert(1)",
        "blob:https://example.com/abc",
        "about:blank",
      ]) {
        const f = browserFixture();
        const r = await f.nav.execute({ url }, f.ctx);
        expect(r.isError, url).toBe(true);
        expect(f.ops, url).toHaveLength(0);
      }
      // file: outside the workspace fence is refused even with approval.
      const outside = browserFixture();
      const r1 = await outside.nav.execute({ url: "file:///C:/Windows/win.ini" }, outside.ctx);
      expect(r1.isError).toBe(true);
      expect(outside.ops).toHaveLength(0);

      // file: inside the workspace is gated; read-only refuses it.
      const insideUrl = `file:///${join(dir, "index.html").replace(/\\/g, "/")}`;
      const ro = browserFixture("read-only");
      const r2 = await ro.nav.execute({ url: insideUrl }, ro.ctx);
      expect(r2.isError).toBe(true);
      expect(ro.ops).toHaveLength(0);

      const rw = browserFixture("workspace-write");
      const r3 = await rw.nav.execute({ url: insideUrl }, rw.ctx);
      expect(r3.isError).toBeFalsy();
      expect(rw.asked[0]!.scope).toMatch(/^navigate:file:[0-9a-f]{16}$/);
      expect(rw.ops[0]!.args?.["allowPrivate"]).toBe(false);
    });

    it("fails closed when hostname resolution fails", async () => {
      const f = browserFixture();
      const r = await f.nav.execute(
        { url: "https://witness-definitely-not-real.invalid/" },
        f.ctx,
      );
      expect(r.isError).toBeFalsy();
      expect(f.asked).toHaveLength(1);
      expect(f.ops[0]!.args?.["allowPrivate"]).toBe(true);
    }, 15000);

    it("full access skips prompts but still marks the navigation allowPrivate", async () => {
      const f = browserFixture("danger-full-access");
      const r = await f.nav.execute({ url: "http://127.0.0.1:3000/" }, f.ctx);
      expect(r.isError).toBeFalsy();
      expect(f.asked).toHaveLength(0);
      expect(f.ops[0]!.args?.["allowPrivate"]).toBe(true);
    });

    it("denied gate never reaches the browser control channel", async () => {
      const f = browserFixture("workspace-write", "deny");
      const r = await f.nav.execute({ url: "http://127.0.0.1:8080/" }, f.ctx);
      expect(r.isError).toBe(true);
      expect(r.content).toContain("用户拒绝");
      expect(f.ops).toHaveLength(0);
    });
  });

  describe("L2 — write_file Read-Before-Overwrite", () => {
    it("refuses blind overwrite / stale overwrite, allows fresh write and new files", async () => {
      const cfg = cfgFor(dir);
      const tools = Object.fromEntries(
        buildFilesystemTools(cfg).map((t) => [t.name, t]),
      );
      const readTimestamps = new Map<string, number>();
      const ctx = makeToolContext(
        cfg,
        new AbortController().signal,
        async () => ({ decision: "accept" as const }),
        undefined,
        undefined,
        undefined,
        readTimestamps,
      );
      const file = join(dir, "notes.txt");
      writeFileSync(file, "old\n", "utf8");

      const w1 = await tools["write_file"]!.execute(
        { path: "notes.txt", content: "new\n" },
        ctx,
      );
      expect(w1.isError).toBe(true);
      expect(w1.content).toContain("必须先调用 read_file");

      const rd = await tools["read_file"]!.execute({ path: "notes.txt" }, ctx);
      expect(rd.isError).toBeFalsy();
      const w2 = await tools["write_file"]!.execute(
        { path: "notes.txt", content: "new\n" },
        ctx,
      );
      expect(w2.isError).toBeFalsy();
      expect(readFileSync(file, "utf8")).toBe("new\n");

      const future = new Date(Date.now() + 5000);
      utimesSync(file, future, future);
      const w3 = await tools["write_file"]!.execute(
        { path: "notes.txt", content: "stale\n" },
        ctx,
      );
      expect(w3.isError).toBe(true);
      expect(w3.content).toContain("已被外部修改");

      const w4 = await tools["write_file"]!.execute(
        { path: "brand-new.txt", content: "fresh\n" },
        ctx,
      );
      expect(w4.isError).toBeFalsy();
      expect(readFileSync(join(dir, "brand-new.txt"), "utf8")).toBe("fresh\n");
    });
  });

  describe("L3 — canonical trust keys, auth.root confinement, cmd quoting", () => {
    it("resolveAuthFile stays inside the home directory", () => {
      const home = process.env.HOME!;
      mkdirSync(join(home, ".trae-cn"), { recursive: true });
      writeFileSync(join(home, ".wb-test-auth.json"), "{}", "utf8");
      writeFileSync(join(home, ".trae-cn", "token.json"), "{}", "utf8");

      expect(resolveAuthFile("~/.wb-test-auth.json")).toBe(join(home, ".wb-test-auth.json"));
      expect(resolveAuthFile("~/.trae-cn/*.json")).toBe(join(home, ".trae-cn", "token.json"));
      expect(resolveAuthFile("~/.wb-*.json")).toBe(join(home, ".wb-test-auth.json"));

      expect(resolveAuthFile("~/../outside.json")).toBeUndefined();
      expect(resolveAuthFile("~/..\\outside.json")).toBeUndefined();
      expect(resolveAuthFile("~/../*.json")).toBeUndefined();
      expect(resolveAuthFile("~//etc/passwd")).toBeUndefined();
      expect(resolveAuthFile("~/C:/Windows/win.ini")).toBeUndefined();
      expect(resolveAuthFile("~/missing*.json")).toBeUndefined();
    });

    it("dedupes trusted MCP workspaces case-insensitively on Windows", async () => {
      const ws = join(dir, "MyProject");
      mkdirSync(ws, { recursive: true });
      const file = trustedMcpWorkspacesFile();
      expect(file.toLowerCase().startsWith(homedir().toLowerCase())).toBe(true);
      // Pre-existing rules written with different casing / trailing noise.
      mkdirSync(join(homedir(), ".witness"), { recursive: true });
      writeFileSync(
        file,
        JSON.stringify([ws, isWin ? ws.toUpperCase() : ws]),
        "utf8",
      );
      const list = readTrustedMcpWorkspaces();
      expect(list).toHaveLength(1);
      let canonical = ws;
      try {
        canonical = (await import("node:fs")).realpathSync.native(ws);
      } catch {
        /* keep ws */
      }
      if (isWin) {
        expect(list[0]).toBe(canonical.toLowerCase());
      }
      trustWorkspaceMcp(ws);
      expect(readTrustedMcpWorkspaces()).toHaveLength(1);
      const persisted = JSON.parse(readFileSync(file, "utf8")) as string[];
      expect(persisted).toHaveLength(1);
    });

    it("skills every MCP argument containing cmd.exe expansion characters would be refused", async () => {
      // quoteWinArg is internal; exercise it through the exported source-level
      // contract: `%`/`!` must never be passed silently to cmd.exe.
      const src = readFileSync(
        join(process.cwd(), "src", "core", "mcp.ts"),
        "utf8",
      );
      const fn = /function quoteWinArg\(s: string\): string \{([\s\S]*?)\n\}/.exec(src);
      expect(fn).not.toBeNull();
      expect(fn![1]).toContain('s.includes("%")');
      expect(fn![1]).toContain('s.includes("!")');
    });
  });

  describe("L4 — credential files never leak through preview/search/edit", () => {
    it("flags credential paths but keeps env templates public", () => {
      expect(isSensitiveFilePath(join(dir, ".env"))).toBe(true);
      expect(isSensitiveFilePath(join(dir, ".env.local"))).toBe(true);
      expect(isSensitiveFilePath(join(dir, ".env.example"))).toBe(false);
      expect(isSensitiveFilePath(join(dir, ".env.sample"))).toBe(false);
      expect(isSensitiveFilePath(join(dir, "id_rsa"))).toBe(true);
      expect(isSensitiveFilePath(join(dir, "id_rsa.pub"))).toBe(false);
      for (const p of [
        ".git-credentials",
        ".npmrc",
        ".netrc",
        "_netrc",
        ".pypirc",
        ".claude.json",
        ".claude/settings.local.json",
        ".aws/credentials",
        ".kube/config",
        ".docker/config.json",
        ".ssh/config",
        ".gnupg/secring.gpg",
        ".git/config",
        ".harness/shadow.git/config",
        "cert.pem",
        "server.key",
      ]) {
        expect(isSensitiveFilePath(join(dir, p)), p).toBe(true);
      }
    });

    it("preview, editor and file picker all refuse credential files", () => {
      const root = join(dir, "ws");
      mkdirSync(join(root, "src"), { recursive: true });
      mkdirSync(join(root, ".kube"), { recursive: true });
      mkdirSync(join(root, ".aws"), { recursive: true });
      writeFileSync(join(root, ".env"), "SECRET=1\n");
      writeFileSync(join(root, ".env.example"), "SECRET=\n");
      writeFileSync(join(root, ".npmrc"), "//registry/:_authToken=x\n");
      writeFileSync(join(root, ".git-credentials"), "https://u:p@h\n");
      writeFileSync(join(root, ".claude.json"), "{}\n");
      writeFileSync(join(root, ".kube", "config"), "token: x\n");
      writeFileSync(join(root, ".aws", "credentials"), "[x]\n");
      writeFileSync(join(root, "src", "app.ts"), "export const app = 1;\n");

      for (const rel of [
        ".env",
        ".npmrc",
        ".git-credentials",
        ".claude.json",
        ".kube/config",
        ".aws/credentials",
      ]) {
        expect(readWorkspaceFile(root, rel), rel).toBeUndefined();
        expect(writeWorkspaceFile(root, rel, "pwn\n"), rel).toBe(false);
        expect(readWorkspaceFile(root, rel), rel).toBeUndefined();
        const hits = searchWorkspaceFiles(root, rel.split("/").pop()!);
        expect(hits.some((h) => h.path === rel), rel).toBe(false);
      }
      expect(readWorkspaceFile(root, ".env.example")).toBeDefined();
      expect(writeWorkspaceFile(root, ".env.example", "SECRET=\n")).toBe(true);
      expect(writeWorkspaceFile(root, "src/app.ts", "export const app = 2;\n")).toBe(true);
      expect(readWorkspaceFile(root, "src/app.ts")?.content).toContain("app = 2");
      const hits = searchWorkspaceFiles(root, "app.ts");
      expect(hits.some((h) => h.path === "src/app.ts")).toBe(true);
      // Unrelated search never lists credential files.
      for (const q of ["env", "npmrc", "credential", "config", "token"]) {
        const found = searchWorkspaceFiles(root, q).map((h) => h.path);
        for (const rel of [".env", ".npmrc", ".git-credentials", ".claude.json", ".kube/config", ".aws/credentials"]) {
          expect(found, `${q} -> ${rel}`).not.toContain(rel);
        }
      }
      expect(existsSync(join(root, ".env"))).toBe(true);
    });
  });
});

// Keep unused-import lint quiet for type-only helpers referenced in docs.
export type _AuditTypes = [Config, ToolResult];
