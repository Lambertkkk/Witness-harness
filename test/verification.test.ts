import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runVerificationCommand,
  formatDiagnosticOutput,
  extractWorkspaceVerification,
} from "../src/core/verification.js";
import { loadConfig } from "../src/core/config.js";
import { Session } from "../src/core/session.js";
import { AgentLoop } from "../src/core/loop.js";
import type { StreamEvent } from "../src/core/types.js";

function sseChunk(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

function chunk(
  delta: Record<string, unknown>,
  finish: string | null = null,
): string {
  return sseChunk({
    id: "mock",
    object: "chat.completion.chunk",
    created: 1,
    model: "deepseek-flash",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
}

function toolCallChunk(id: string, name: string, args: string): string {
  return chunk({
    tool_calls: [
      { index: 0, id, type: "function", function: { name, arguments: args } },
    ],
  });
}

describe("ADR 0033: Verification Loop (Post-Edit Diagnostics & Stop Hook)", () => {
  let dir: string;
  let server: Server;
  let port: number;
  let baseUrl: string;
  let mockSteps: Array<(req: any, res: ServerResponse) => void> = [];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let body = "";
      req.on("data", (c) => (body += c.toString("utf8")));
      req.on("end", () => {
        const parsed = body ? JSON.parse(body) : {};
        const step = mockSteps.shift();
        if (step) {
          step(parsed, res);
        } else {
          res.writeHead(500);
          res.end("No more mock steps");
        }
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const a = server.address();
        port = typeof a === "object" && a ? a.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-verify-"));
    mockSteps = [];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe("runVerificationCommand & output formatter", () => {
    it("runs successful command and captures output", async () => {
      const res = await runVerificationCommand(
        "node -e \"console.log('hello ok')\"",
        dir,
      );
      expect(res.ok).toBe(true);
      expect(res.exitCode).toBe(0);
      expect(res.output).toContain("hello ok");
      expect(res.durationMs).toBeGreaterThanOrEqual(0);
    });

    it("handles non-zero exit code and captures stderr", async () => {
      const res = await runVerificationCommand(
        "node -e \"console.error('type err'); process.exit(1)\"",
        dir,
      );
      expect(res.ok).toBe(false);
      expect(res.exitCode).toBe(1);
      expect(res.output).toContain("type err");
    });

    it("truncates long outputs keeping head and tail", () => {
      const lines = Array.from({ length: 150 }, (_, i) => `line-${i + 1}`);
      const raw = lines.join("\n");
      const out = formatDiagnosticOutput(raw, 50);
      expect(out).toContain("line-1");
      expect(out).toContain("line-30");
      expect(out).toContain("line-150");
      expect(out).toContain("省略中间");
    });

    it("extracts verification commands from YAML frontmatter in AGENTS.md", () => {
      const agentsMd = `---
verify_command: "pnpm test"
post_edit_command: "pnpm tsc --noEmit"
---

# Instructions
Do not delete files.
`;
      writeFileSync(join(dir, "AGENTS.md"), agentsMd, "utf8");
      const extracted = extractWorkspaceVerification(dir);
      expect(extracted.verifyCommand).toBe("pnpm test");
      expect(extracted.postEditCommand).toBe("pnpm tsc --noEmit");
    });

    it("extracts verification commands from HTML comment in AGENTS.md", () => {
      const agentsMd = `<!-- witness: { "verifyCommand": "npm run check" } -->
# Some content
`;
      writeFileSync(join(dir, "AGENTS.md"), agentsMd, "utf8");
      const extracted = extractWorkspaceVerification(dir);
      expect(extracted.verifyCommand).toBe("npm run check");
    });
  });

  describe("Stop Hook & Batch-Tail Hook in AgentLoop", () => {
    it("intercepts completion when verifyCommand fails and re-prompts model to fix", async () => {
      const events: StreamEvent[] = [];
      const testFile = join(dir, "run.js");

      // Verify command checks if run.js contains "PASS"
      const verifyCmd = `node -e "const fs = require('fs'); if (!fs.readFileSync('run.js', 'utf8').includes('PASS')) process.exit(1)"`;

      const cfg = loadConfig({
        cwd: dir,
        workspaceRoot: dir,
        baseURL: baseUrl,
        apiKey: "sk-mock",
        verifyCommand: verifyCmd,
        maxVerifyRetries: 2,
      });

      // Step 1: Model writes failing content (does not include PASS)
      mockSteps.push((_req, res) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(
          toolCallChunk(
            "call_w1",
            "write_file",
            JSON.stringify({ path: "run.js", content: "console.log('FAIL');" }),
          ),
        );
        res.write(chunk({}, "tool_calls"));
        res.write("data: [DONE]\n\n");
        res.end();
      });

      // Step 2: Model receives tool result, thinks it's done ("I am finished")
      mockSteps.push((_req, res) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(chunk({ content: "I have written the file and it is complete." }));
        res.write(chunk({}, "stop"));
        res.write("data: [DONE]\n\n");
        res.end();
      });

      // Step 3: Stop Hook triggers! verifyCmd fails! Injects error. Model now fixes it.
      mockSteps.push((req, res) => {
        const lastMsg = req.messages[req.messages.length - 1];
        expect(lastMsg.content).toContain("【验证门禁未通过】");

        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(
          toolCallChunk(
            "call_w2",
            "write_file",
            JSON.stringify({ path: "run.js", content: "console.log('PASS');" }),
          ),
        );
        res.write(chunk({}, "tool_calls"));
        res.write("data: [DONE]\n\n");
        res.end();
      });

      // Step 4: Model finishes after fixing
      mockSteps.push((_req, res) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(chunk({ content: "All fixed now." }));
        res.write(chunk({}, "stop"));
        res.write("data: [DONE]\n\n");
        res.end();
      });

      const session = Session.create(cfg);
      const loop = new AgentLoop(cfg, session);

      const runPromise = loop.run({
        prompt: "Write run.js",
        signal: new AbortController().signal,
        askApproval: async () => ({ decision: "accept" as const }),
        onEvent: (e) => events.push(e),
      });

      const res = await runPromise;
      if (res.reason !== "completed") {
        console.error("RUN FAILED WITH:", res.error, events);
      }
      expect(res.reason).toBe("completed");

      // Verify that verification events were emitted
      const starts = events.filter((e) => e.type === "verification_start");
      const ends = events.filter((e) => e.type === "verification_end");
      expect(starts.length).toBe(2); // First failed, second passed
      expect(ends.length).toBe(2);
      expect((ends[0] as any).ok).toBe(false);
      expect((ends[1] as any).ok).toBe(true);

      // Verify that the file ended up with PASS
      const content = session.all;
      expect(content.some((e: any) => e.content && String(e.content).includes("【验证门禁未通过】"))).toBe(true);
    });

    it("appends post-edit diagnostic warning to write tool output when postEditCommand fails", async () => {
      const diagCmd = "node -e \"console.error('syntax error: line 5'); process.exit(1)\"";

      const cfg = loadConfig({
        cwd: dir,
        workspaceRoot: dir,
        baseURL: baseUrl,
        apiKey: "sk-mock",
        postEditCommand: diagCmd,
      });

      mockSteps.push((_req, res) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(
          toolCallChunk(
            "call_edit1",
            "write_file",
            JSON.stringify({ path: "app.js", content: "console.log('test')" }),
          ),
        );
        res.write(chunk({}, "tool_calls"));
        res.write("data: [DONE]\n\n");
        res.end();
      });

      mockSteps.push((_req, res) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(chunk({ content: "Done" }));
        res.write(chunk({}, "stop"));
        res.write("data: [DONE]\n\n");
        res.end();
      });

      const session = Session.create(cfg);
      const loop = new AgentLoop(cfg, session);

      await loop.run({
        prompt: "Write app.js",
        signal: new AbortController().signal,
        askApproval: async () => ({ decision: "accept" as const }),
      });

      const toolResults = session.all.filter((e) => e.type === "item/toolResult") as any[];
      expect(toolResults.length).toBe(1);
      expect(toolResults[0].content).toContain("⚠️ [Post-Edit 增量诊断警告]");
      expect(toolResults[0].content).toContain("syntax error: line 5");
    });
  });
});
