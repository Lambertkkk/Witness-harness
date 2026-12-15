/**
 * Computer-use tools: fake-runner contract tests (coordinate mapping,
 * approval gating, env passing) plus one guarded live screenshot on
 * Windows (skips elsewhere).
 */
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Config, ToolContext } from "../src/core/types.js";
import { buildComputerTools, type ComputerRunner } from "../src/tools/computer.js";

const dirs: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "cu-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeCfg(root: string): Config {
  return { workspaceRoot: root, cwd: root } as unknown as Config;
}

function makeCtx(
  root: string,
  over: Partial<ToolContext> = {},
): ToolContext {
  return {
    cwd: root,
    workspaceRoot: root,
    signal: new AbortController().signal,
    permissionMode: "workspace-write",
    askApproval: async () => ({ decision: "accept" }),
    resolvePath: (p: string) => join(root, p),
    ...over,
  } as ToolContext;
}

interface Call {
  action: string;
  env: Record<string, string>;
}

function fakeRunner(calls: Call[]): ComputerRunner {
  return async (action, env) => {
    calls.push({ action, env });
    if (action === "screenshot") {
      writeFileSync(env["CU_OUT"]!, Buffer.from("fake-jpeg-bytes"));
      return {
        stdout: JSON.stringify({ width: 800, height: 600, screenWidth: 1600, screenHeight: 1200 }),
      };
    }
    return { stdout: "" };
  };
}

describe("buildComputerTools (fake runner)", () => {
  it("screenshot returns an image block and remembers the coordinate scale", async () => {
    const root = tempRoot();
    const calls: Call[] = [];
    const tools = buildComputerTools(makeCfg(root), fakeRunner(calls));
    const byName = new Map(tools.map((t) => [t.name, t]));
    const ctx = makeCtx(root);

    const shot = await byName.get("computer_screenshot")!.execute({}, ctx);
    expect(shot.isError).toBeUndefined();
    expect(shot.images).toHaveLength(1);
    expect(shot.images?.[0]?.mimeType).toBe("image/jpeg");
    expect(shot.content).toContain("缩放比 2.00");

    // Approval accepted in workspace-write mode: click at screenshot
    // coordinates (400,300) must map to screen (800,600) at scale 2.
    const click = await byName
      .get("computer_click")!
      .execute({ x: 400, y: 300 }, ctx);
    expect(click.isError).toBeUndefined();
    const clickCall = calls.find((c) => c.action === "click")!;
    expect(clickCall.env["CU_X"]).toBe("800");
    expect(clickCall.env["CU_Y"]).toBe("600");
    expect(clickCall.env["CU_BUTTON"]).toBe("left");
  });

  it("refuses mutating actions when approval is declined, without running them", async () => {
    const root = tempRoot();
    const calls: Call[] = [];
    const tools = buildComputerTools(makeCfg(root), fakeRunner(calls));
    const click = tools.find((t) => t.name === "computer_click")!;
    const ctx = makeCtx(root, {
      askApproval: async () => ({ decision: "decline", feedback: "别点那里" }),
    });
    const res = await click.execute({ x: 10, y: 10 }, ctx);
    expect(res.isError).toBe(true);
    expect(res.content).toContain("别点那里");
    expect(calls.some((c) => c.action === "click")).toBe(false);
  });

  it("refuses outright in read-only mode; passes type text through env", async () => {
    const root = tempRoot();
    const calls: Call[] = [];
    const tools = buildComputerTools(makeCfg(root), fakeRunner(calls));
    const type = tools.find((t) => t.name === "computer_type")!;

    const ro = await type.execute(
      { text: "你好" },
      makeCtx(root, { permissionMode: "read-only" }),
    );
    expect(ro.isError).toBe(true);
    expect(calls).toHaveLength(0);

    const ok = await type.execute({ text: "你好" }, makeCtx(root));
    expect(ok.isError).toBeUndefined();
    // calls[0] may be the frontapp scope probe; find the type action.
    expect(calls.find((c) => c.action === "type")?.env["CU_TEXT"]).toBe("你好");
  });
});

describe("buildComputerTools (live, Windows)", () => {
  it(
    "captures a real screenshot file",
    async () => {
      if (process.platform !== "win32") return;
      const root = tempRoot();
      const tools = buildComputerTools(makeCfg(root));
      const shotTool = tools.find((t) => t.name === "computer_screenshot")!;
      const res = await shotTool.execute({}, makeCtx(root));
      expect(res.isError).toBeUndefined();
      const path = String((res.details as { path?: string })?.path ?? "");
      expect(path).toBeTruthy();
      expect(existsSync(path)).toBe(true);
      expect(statSync(path).size).toBeGreaterThan(1000);
      expect(res.images?.[0]?.mimeType).toBe("image/jpeg");
      expect((res.images?.[0]?.data.length ?? 0)).toBeGreaterThan(1000);
    },
    60000,
  );
});
