import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, applyProfile } from "../src/core/config.js";
import { ContextManager } from "../src/core/compression.js";
import { Session } from "../src/core/session.js";
import { classifyCommand } from "../src/tools/bash.js";
import { confinePath, makeToolContext } from "../src/tools/helpers.js";
import { buildFilesystemTools } from "../src/tools/filesystem.js";
import {
  upsertUserProfile,
  removeUserProfile,
  loadUserConfig,
  saveUserConfig,
  saveKeyToEnvFile,
} from "../src/core/user-config.js";

describe("Security, guards, compaction, and user-config fixes", () => {
  let dir = "";
  let prevHome: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-audit-"));
    prevHome = process.env.HARNESS_HOME;
    process.env.HARNESS_HOME = join(dir, ".harness-home");
    mkdirSync(process.env.HARNESS_HOME, { recursive: true });
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HARNESS_HOME;
    else process.env.HARNESS_HOME = prevHome;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it("blocks direct access to .env and private keys while allowing .env.example", () => {
    const cfg = loadConfig({ cwd: dir, workspaceRoot: dir, apiKey: "sk-test" });
    writeFileSync(join(dir, ".env"), "DEEPSEEK_API_KEY=sk-secret\n", "utf8");
    writeFileSync(join(dir, ".env.example"), "DEEPSEEK_API_KEY=\n", "utf8");
    writeFileSync(join(dir, "id_rsa"), "PRIVATE", "utf8");

    expect(() => confinePath(".env", cfg)).toThrow(/敏感凭据/);
    expect(() => confinePath("id_rsa", cfg)).toThrow(/敏感凭据/);
    expect(() => confinePath("cert.pem", cfg)).toThrow(/敏感凭据/);
    expect(() => confinePath(".env.example", cfg)).not.toThrow();
  });

  it("enforces read-only and redirect rules in classifyCommand", () => {
    expect(classifyCommand("ls -la", "read-only")).toBe("allow");
    expect(classifyCommand("git status", "read-only")).toBe("allow");
    expect(classifyCommand("rm -rf dist", "read-only")).toBe("deny");
    expect(classifyCommand("echo hi > out.txt", "read-only")).toBe("deny");
    // ADR 0041: cmd.exe treats `&` and LF as separators.
    expect(classifyCommand("ls & rd /s /q dist", "read-only")).toBe("deny");
    expect(classifyCommand("echo hi\nrd /s /q dist", "read-only")).toBe("deny");

    expect(classifyCommand("echo hi > out.txt", "workspace-write")).toBe("ask");
    expect(classifyCommand("git status 2>&1; echo done", "workspace-write")).toBe("allow");
    // ADR 0041: single `&` and newlines are separators; unknown programs ask.
    expect(classifyCommand("ls & node evil.js", "workspace-write")).toBe("ask");
    expect(classifyCommand("echo hi\nrd /s /q dist", "workspace-write")).toBe("ask");
    expect(classifyCommand("echo $(whoami)", "workspace-write")).toBe("ask");
    expect(classifyCommand("powershell -c dir", "workspace-write")).toBe("ask");
  });

  it("read-only allowlist does not leak credentials or execute via flags", () => {
    // env dumps credential-shaped variables into model context.
    expect(classifyCommand("env", "read-only")).toBe("deny");
    expect(classifyCommand("printenv PATH", "read-only")).toBe("deny");
    // Credential files as plain arguments.
    expect(classifyCommand("cat ~/.ssh/id_rsa", "read-only")).toBe("deny");
    expect(classifyCommand("cat .env", "read-only")).toBe("deny");
    expect(classifyCommand("cat .env.example", "read-only")).toBe("allow");
    // rg --pre runs a processor command.
    expect(classifyCommand("rg --pre ./hook.sh foo", "read-only")).toBe("deny");
    // git diff --output writes a file.
    expect(classifyCommand("git diff --output=out.patch", "read-only")).toBe("deny");
    // find action flags.
    expect(classifyCommand("find . -name '*.log' -delete", "read-only")).toBe("deny");
    // And in workspace-write these ask instead of silently allowing.
    expect(classifyCommand("cat .env", "workspace-write")).toBe("ask");
    expect(classifyCommand("rg --pre ./hook.sh foo", "workspace-write")).toBe("ask");
    expect(classifyCommand("env", "workspace-write")).toBe("ask");
  });

  it("enforces Read-Before-Edit and file staleness when readTimestamps is provided", async () => {
    const cfg = loadConfig({ cwd: dir, workspaceRoot: dir, apiKey: "sk-test" });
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
    const file = join(dir, "app.ts");
    writeFileSync(file, "const x = 1;\n", "utf8");

    // 1. Editing before reading fails
    const r1 = await tools["edit_file"]!.execute(
      { path: "app.ts", old_string: "const x = 1;", new_string: "const x = 2;" },
      ctx,
    );
    expect(r1.isError).toBe(true);
    expect(r1.content).toContain("必须先调用 read_file");

    // 2. Reading populates readTimestamps, then edit succeeds
    await tools["read_file"]!.execute({ path: "app.ts" }, ctx);
    const r2 = await tools["edit_file"]!.execute(
      { path: "app.ts", old_string: "const x = 1;", new_string: "const x = 2;" },
      ctx,
    );
    expect(r2.isError).toBeFalsy();

    // 3. External modification makes timestamp stale
    const future = new Date(Date.now() + 5000);
    utimesSync(file, future, future);
    const r3 = await tools["edit_file"]!.execute(
      { path: "app.ts", old_string: "const x = 2;", new_string: "const x = 3;" },
      ctx,
    );
    expect(r3.isError).toBe(true);
    expect(r3.content).toContain("已被外部修改");
  });

  it("triggers shouldCompact using real prompt_tokens when available", () => {
    const cfg = loadConfig({
      cwd: dir,
      workspaceRoot: dir,
      apiKey: "sk-test",
      contextWindow: 1000,
      compactThreshold: 0.8,
    });
    const session = Session.create(cfg);
    const cm = new ContextManager(cfg);
    expect(cm.shouldCompact(session, 500)).toBe(false);
    expect(cm.shouldCompact(session, 850)).toBe(true);
  });

  it("persists custom model profiles and .env keys", () => {
    upsertUserProfile({
      name: "gpt4o",
      model: "gpt-4o",
      baseURL: "https://api.openai.com/v1",
      apiKey: "sk-openai-test",
      contextWindow: 128_000,
      thinking: false,
    });
    const ucfg = loadUserConfig();
    expect(ucfg.profiles?.length).toBe(1);
    saveUserConfig({ ...ucfg, defaultProfile: "gpt4o" });

    const base = loadConfig({ cwd: dir, workspaceRoot: dir });
    expect(base.model).toBe("gpt-4o");
    expect(base.baseURL).toBe("https://api.openai.com/v1");
    expect(base.apiKey).toBe("sk-openai-test");

    const applied = applyProfile(base, ucfg.profiles![0]!);
    expect(applied.thinking).toBe(false);
    expect(removeUserProfile("gpt4o")).toBe(true);

    const envFile = join(dir, ".env");
    writeFileSync(envFile, "FOO=bar\nDEEPSEEK_API_KEY=old\n", "utf8");
    saveKeyToEnvFile(envFile, "DEEPSEEK_API_KEY", "sk-new");
    saveKeyToEnvFile(envFile, "OPENAI_API_KEY", "sk-oai");
    const saved = readFileSync(envFile, "utf8");
    expect(saved).toContain("DEEPSEEK_API_KEY=sk-new");
    expect(saved).toContain("OPENAI_API_KEY=sk-oai");
    expect(saved).toContain("FOO=bar");
  });
});
