/**
 * Server-level E2E: drive AcpAdapter (the same code `witness --server` uses)
 * against a mock DeepSeek SSE server. Proves the desktop protocol path:
 * initialize -> session/new -> prompt -> streamed updates -> approval request
 * -> client decision -> tool execution -> diff list.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.js";
import type { Config } from "../src/core/types.js";
import {
  AcpAdapter,
} from "../src/server/acp-adapter.js";
import { JsonLineWriter, type RpcMessage } from "../src/server/protocol.js";

let port = 0;
let server: Server;
let scenario: "bash_with_approval" | "simple" | "write_file" = "simple";
/** System prompts seen by the mock LLM, in request order. */
const systemsSeen: string[] = [];
let dir = "";

function chunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    id: "mock",
    object: "chat.completion.chunk",
    created: 1,
    model: "deepseek-flash",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}
function toolChunk(id: string, name: string, args: string): string {
  return chunk({
    tool_calls: [
      { index: 0, id, type: "function", function: { name, arguments: args } },
    ],
  });
}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (!(req.url ?? "").endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const parts: Buffer[] = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
        messages?: { role: string; content?: unknown }[];
      };
      const sys = body.messages?.find((m) => m.role === "system");
      if (sys && typeof sys.content === "string") systemsSeen.push(sys.content);
      const last = body.messages?.[body.messages.length - 1];
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      if (scenario === "simple") {
        res.write(chunk({ content: "完成。" }));
        res.write(chunk({}, "stop"));
      } else if (scenario === "write_file" && last?.role !== "tool") {
        res.write(
          toolChunk(
            "call_write",
            "write_file",
            JSON.stringify({ path: "e2e-out.md", content: "# 标题\n正文内容" }),
          ),
        );
        res.write(chunk({}, "tool_calls"));
      } else if (last?.role === "tool") {
        res.write(chunk({ content: "命令已执行。" }));
        res.write(chunk({}, "stop"));
      } else {
        res.write(
          toolChunk(
            "call_bash",
            "bash",
            JSON.stringify({ command: `node -e "require('fs').writeFileSync('server-e2e.txt','witness-server-e2e')"` }),
          ),
        );
        res.write(chunk({}, "tool_calls"));
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "witness-server-e2e-"));
  writeFileSync(join(dir, "seed.txt"), "seed\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function cfg(): Config {
  return loadConfig({
    provider: "deepseek",
    apiKey: "sk-mock",
    baseURL: `http://127.0.0.1:${port}`,
    cwd: dir,
    workspaceRoot: dir,
    sessionsDir: join(dir, ".harness", "sessions"),
    instructionFiles: [],
    thinking: false,
    webMode: "off",
  });
}

function makeAdapter(overrides: Partial<Config>) {
  const outbound: RpcMessage[] = [];
  const writer = new JsonLineWriter((line) => outbound.push(JSON.parse(line)));
  const adapter = new AcpAdapter(writer, overrides);
  return { adapter, outbound, writer };
}

async function waitFor(pred: () => boolean, timeoutMs = 6000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("AcpAdapter E2E over mock LLM", () => {
  it("streams a simple turn as session/update notifications", async () => {
    scenario = "simple";
    const { adapter, outbound } = makeAdapter(cfg());
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    await adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    await adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId: newRes.result.sessionId, text: "你好" },
    });
    await waitFor(() =>
      outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );
    const text = outbound
      .filter((m) => "method" in m && m.method === "session/update")
      .map((m) => JSON.stringify(m))
      .join("\n");
    expect(text).toContain("text_delta");
    expect(text).toContain("完成。");
  });

  it("asks approval for a bash tool, then executes it and exposes diff", async () => {
    scenario = "bash_with_approval";
    const config = cfg();
    const { adapter, outbound } = makeAdapter(config);
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    await adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    await adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId: newRes.result.sessionId, text: "写一个文件" },
    });
    await waitFor(() =>
      outbound.some(
        (m) => "method" in m && m.method === "session/request_permission",
      ),
    );
    const req = outbound.find(
      (m) => "method" in m && m.method === "session/request_permission",
    ) as { id: string | number };
    await adapter.handle({ id: req.id, result: { decision: "accept" } });
    await waitFor(() => existsSync(join(dir, "server-e2e.txt")));
    await waitFor(() =>
      outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );
    const diffRes = await new Promise<RpcMessage>((resolve) => {
      // dispatch is async; call handle and pick the response by id
      void adapter.handle({ id: 99, method: "witness/diff/list", params: {} });
      const poll = setInterval(() => {
        const found = outbound.find((m) => "id" in m && m.id === 99);
        if (found) {
          clearInterval(poll);
          resolve(found);
        }
      }, 10);
    });
    const files = (diffRes as { result: { files: { path: string }[] } }).result.files;
    expect(files.some((f) => f.path === "server-e2e.txt")).toBe(true);
  });

  it("lists persisted sessions and replays history on resume", async () => {
    scenario = "simple";
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: "你好" },
    });
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );

    // A fresh adapter (a restarted server) has no live sessions; the
    // persisted one must still be listed and resumable with replay.
    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({ id: 2, method: "session/list", params: {} });
    const listRes = second.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessions: Array<{ id: string; persisted?: boolean }> } };
    expect(
      listRes.result.sessions.some((s) => s.id === sessionId && s.persisted === true),
    ).toBe(true);

    await second.adapter.handle({
      id: 3,
      method: "session/resume",
      params: { sessionId },
    });
    const updates = second.outbound
      .filter((m) => "method" in m && m.method === "session/update")
      .map((m) => JSON.stringify(m))
      .join("\n");
    expect(updates).toContain("user_message");
    expect(updates).toContain("你好");
    expect(updates).toContain("完成。");
  });

  it("pages history replay backwards instead of capping at the tail window", async () => {
    scenario = "simple";
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: "第一轮" },
    });
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );
    await first.adapter.handle({
      id: 4,
      method: "session/prompt",
      params: { sessionId, text: "第二轮" },
    });
    await waitFor(
      () =>
        first.outbound.filter(
          (m) =>
            "method" in m &&
            m.method === "session/update" &&
            JSON.stringify(m).includes("agent_end"),
        ).length >= 2,
    );

    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({
      id: 2,
      method: "session/resume",
      params: { sessionId, limit: 1 },
    });
    const resumeRes = second.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as {
      result: {
        sessionId: string;
        replayed: number;
        total: number;
        hasMore: boolean;
        oldestIndex: number;
      };
    };
    expect(resumeRes.result.replayed).toBe(1);
    expect(resumeRes.result.total).toBeGreaterThan(1);
    expect(resumeRes.result.hasMore).toBe(true);
    expect(resumeRes.result.oldestIndex).toBe(resumeRes.result.total - 1);
    const updates = second.outbound
      .filter((m) => "method" in m && m.method === "session/update")
      .map((m) => JSON.stringify(m))
      .join("\n");
    expect(updates).not.toContain("仅显示最近");

    // Page backwards: before=oldestIndex yields the previous slice.
    const third = makeAdapter(cfg());
    await third.adapter.handle({ id: 1, method: "initialize", params: {} });
    await third.adapter.handle({
      id: 2,
      method: "session/resume",
      params: { sessionId, limit: 1, before: resumeRes.result.oldestIndex },
    });
    const pageRes = third.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { replayed: number; oldestIndex: number } };
    expect(pageRes.result.replayed).toBe(1);
    expect(pageRes.result.oldestIndex).toBe(resumeRes.result.oldestIndex - 1);
    const pageUpdates = third.outbound
      .filter((m) => "method" in m && m.method === "session/update")
      .map((m) => JSON.stringify(m))
      .join("\n");
    expect(pageUpdates).toContain("第二轮");
  });

  it("replays sent images with the user message on resume", async () => {
    scenario = "simple";
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: {
        sessionId,
        text: "看这张图",
        attachments: [{ type: "image", data: "QUJD", mimeType: "image/png" }],
      },
    });
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );

    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({
      id: 2,
      method: "session/resume",
      params: { sessionId },
    });
    const userUpdates = second.outbound.filter(
      (m) =>
        "method" in m &&
        m.method === "session/update" &&
        JSON.stringify(m).includes('"user_message"'),
    );
    expect(userUpdates).toHaveLength(1);
    const upd = (
      userUpdates[0] as { params: { update: Record<string, unknown> } }
    ).params.update;
    expect(upd.text).toContain("看这张图");
    expect(upd.images).toEqual([{ data: "QUJD", mimeType: "image/png" }]);
  });

  it("resolves workspace-relative image attachment paths on prompt", async () => {
    scenario = "simple";
    // `@` mentions arrive workspace-relative; resolving them against
    // the server process cwd used to drop the image silently.
    writeFileSync(join(dir, "rel-shot.png"), Buffer.from("RELBYTES"));
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: {
        sessionId,
        text: "相对路径的图",
        attachments: [{ kind: "image", path: "rel-shot.png" }],
      },
    });
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );

    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({
      id: 2,
      method: "session/resume",
      params: { sessionId },
    });
    const joined = JSON.stringify(second.outbound);
    const expected = Buffer.from("RELBYTES").toString("base64");
    expect(joined).toContain(expected);
    expect(joined).toContain("相对路径的图");
  });

  it("queued follow-up keeps its attachments into the next turn", async () => {
    scenario = "bash_with_approval";
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: "第一轮" },
    });
    await waitFor(() =>
      first.outbound.some(
        (m) => "method" in m && m.method === "session/request_permission",
      ),
    );
    // While the first turn is parked on approval, send a follow-up
    // WITH an image: it must wait in the queue and keep its bytes.
    await first.adapter.handle({
      id: 4,
      method: "session/prompt",
      params: {
        sessionId,
        text: "第二轮带图",
        attachments: [{ type: "image", data: "UVVF", mimeType: "image/png" }],
      },
    });
    let accepted = 0;
    const acceptNext = async () => {
      await waitFor(
        () =>
          first.outbound.filter(
            (m) => "method" in m && m.method === "session/request_permission",
          ).length > accepted,
      );
      const seen = first.outbound.filter(
        (m) => "method" in m && m.method === "session/request_permission",
      ) as Array<{ id: string | number }>;
      const req = seen[seen.length - 1]!;
      accepted++;
      await first.adapter.handle({ id: req.id, result: { decision: "accept" } });
    };
    await acceptNext();
    // Follow-up turn starts and asks approval for its own bash call.
    await acceptNext();
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );

    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({
      id: 2,
      method: "session/resume",
      params: { sessionId },
    });
    const userUpdates = second.outbound.filter(
      (m) =>
        "method" in m &&
        m.method === "session/update" &&
        JSON.stringify(m).includes('"user_message"'),
    );
    const upd = userUpdates
      .map(
        (m) =>
          (m as { params: { update: Record<string, unknown> } }).params.update,
      )
      .find((u) => String(u.text ?? "").includes("第二轮带图"));
    expect(upd).toBeDefined();
    expect(upd!.images).toEqual([{ data: "UVVF", mimeType: "image/png" }]);
  });

  it("auto-names a new session after the first exchange", async () => {
    scenario = "simple";
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: "你好世界" },
    });
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("session_title"),
      ),
    );
    const titleMsg = first.outbound.find(
      (m) =>
        "method" in m &&
        m.method === "session/update" &&
        JSON.stringify(m).includes("session_title"),
    ) as { params: { update: { title: string } } };
    // Mock model replies "完成。" to everything → summarized title "完成".
    expect(titleMsg.params.update.title).toBe("完成");

    // The title is persisted as thread/title: a fresh adapter lists it.
    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({ id: 2, method: "session/list", params: {} });
    const listRes = second.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessions: Array<{ id: string; title?: string }> } };
    expect(listRes.result.sessions.find((s) => s.id === sessionId)?.title).toBe("完成");
  });

  it("renames a live session and forks it into an independent copy", async () => {
    scenario = "simple";
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: "你好世界" },
    });
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );

    // Rename (live path): thread/title append + session_title notify.
    await first.adapter.handle({
      id: 4,
      method: "witness/sessions/rename",
      params: { sessionId, title: "我的会话" },
    });
    const renameRes = first.outbound.find(
      (m) => "id" in m && m.id === 4,
    ) as { result: { ok: boolean } };
    expect(renameRes.result.ok).toBe(true);
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("我的会话"),
      ),
    );

    // Fork: new independent session carrying the full history.
    await first.adapter.handle({
      id: 5,
      method: "witness/sessions/fork",
      params: { sessionId },
    });
    const forkRes = first.outbound.find(
      (m) => "id" in m && m.id === 5,
    ) as { result: { ok: boolean; sessionId: string; title: string } };
    expect(forkRes.result.ok).toBe(true);
    const forkId = forkRes.result.sessionId;
    expect(forkId).not.toBe(sessionId);
    expect(forkRes.result.title).toBe("我的会话（分叉）");

    // Both sessions list on a fresh adapter; the fork renames/replays.
    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({ id: 2, method: "session/list", params: {} });
    const listRes = second.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessions: Array<{ id: string; title?: string }> } };
    expect(listRes.result.sessions.find((s) => s.id === sessionId)?.title).toBe("我的会话");
    expect(listRes.result.sessions.find((s) => s.id === forkId)?.title).toBe("我的会话（分叉）");

    await second.adapter.handle({
      id: 3,
      method: "session/resume",
      params: { sessionId: forkId },
    });
    const updates = second.outbound
      .filter((m) => "method" in m && m.method === "session/update")
      .map((m) => JSON.stringify(m))
      .join("\n");
    expect(updates).toContain("你好世界");
    expect(updates).toContain("完成。");
  });

  it("replay rebuilds files_created so deliverable cards survive re-entry", async () => {
    scenario = "write_file";
    const first = makeAdapter(cfg());
    await first.adapter.handle({ id: 1, method: "initialize", params: {} });
    await first.adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = first.outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;
    await first.adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: "写个文件" },
    });
    // write_file may need an approval round-trip first.
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          (m.method === "session/request_permission" ||
            JSON.stringify(m).includes("agent_end")),
      ),
    );
    const permReq = first.outbound.find(
      (m) => "method" in m && m.method === "session/request_permission",
    ) as { id: string | number } | undefined;
    if (permReq) {
      await first.adapter.handle({ id: permReq.id, result: { decision: "accept" } });
    }
    await waitFor(() => existsSync(join(dir, "e2e-out.md")));
    await waitFor(() =>
      first.outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );
    const liveText = first.outbound.map((m) => JSON.stringify(m)).join("\n");
    expect(liveText).toContain("files_created");

    // Fresh adapter = re-entering the session: replay must rebuild it.
    const second = makeAdapter(cfg());
    await second.adapter.handle({ id: 1, method: "initialize", params: {} });
    await second.adapter.handle({
      id: 2,
      method: "session/resume",
      params: { sessionId },
    });
    const replayText = second.outbound.map((m) => JSON.stringify(m)).join("\n");
    expect(replayText).toContain("files_created");
    expect(replayText).toContain("e2e-out.md");
  });

  it("expert mode adds the expert prompt section; minimal does not", async () => {
    scenario = "simple";
    const { adapter, outbound } = makeAdapter(cfg());
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    await adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    const sessionId = newRes.result.sessionId;

    const markExpert = systemsSeen.length;
    await adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: "你好", mode: "expert" },
    });
    await waitFor(() =>
      outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );
    const expertSystems = systemsSeen.slice(markExpert);
    expect(expertSystems.some((s) => s.includes("专家模式（严谨执行准则）"))).toBe(true);
    expect(expertSystems.some((s) => s.includes("外科手术式修改"))).toBe(true);

    const markMinimal = systemsSeen.length;
    await adapter.handle({
      id: 4,
      method: "session/prompt",
      params: { sessionId, text: "再来", mode: "minimal" },
    });
    await waitFor(
      () =>
        outbound.filter(
          (m) =>
            "method" in m &&
            m.method === "session/update" &&
            JSON.stringify(m).includes("agent_end"),
        ).length >= 2,
    );
    const minimalSystems = systemsSeen.slice(markMinimal);
    expect(minimalSystems.length).toBeGreaterThan(0);
    expect(minimalSystems.some((s) => s.includes("专家模式（严谨执行准则）"))).toBe(false);
  });

  it("applies per-prompt model and permission from the client", async () => {
    scenario = "simple";
    const { adapter, outbound } = makeAdapter(cfg());
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    await adapter.handle({ id: 2, method: "session/new", params: {} });
    const newRes = outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { sessionId: string } };
    await adapter.handle({
      id: 3,
      method: "session/prompt",
      params: {
        sessionId: newRes.result.sessionId,
        text: "你好",
        model: "deepseek-reasoner",
        permission: "full",
      },
    });
    await waitFor(() =>
      outbound.some(
        (m) =>
          "method" in m &&
          m.method === "session/update" &&
          JSON.stringify(m).includes("agent_end"),
      ),
    );
    await adapter.handle({ id: 4, method: "session/list", params: {} });
    const listRes = outbound.find(
      (m) => "id" in m && m.id === 4,
    ) as {
      result: {
        sessions: Array<{ id: string; model: string; permissionMode: string }>;
      };
    };
    const mine = listRes.result.sessions.find((s) => s.id === newRes.result.sessionId);
    expect(mine?.model).toBe("deepseek-reasoner");
    expect(mine?.permissionMode).toBe("danger-full-access");
  });

  it("searches workspace files for @-mentions", async () => {
    const { adapter, outbound } = makeAdapter(cfg());
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    await adapter.handle({
      id: 2,
      method: "witness/files/search",
      params: { query: "seed" },
    });
    const res = outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { files: Array<{ path: string; kind: string }> } };
    expect(res.result.files[0]).toMatchObject({ path: "seed.txt", kind: "file" });
  });

  it("lists workspace files and reports git branch (null outside a repo)", async () => {
    const { adapter, outbound } = makeAdapter(cfg());
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    await adapter.handle({ id: 2, method: "witness/files/list", params: {} });
    const listRes = outbound.find(
      (m) => "id" in m && m.id === 2,
    ) as { result: { files: string[] } };
    expect(listRes.result.files).toContain("seed.txt");
    await adapter.handle({ id: 3, method: "witness/git/branch", params: {} });
    const branchRes = outbound.find(
      (m) => "id" in m && m.id === 3,
    ) as { result: { branch: string | null } };
    expect(branchRes.result.branch).toBeNull();
  });
});
