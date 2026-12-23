/**
 * Plugin wire adapters (WorkBuddy / Trae): contract tests against a stubbed
 * fetch — header identity, body shape, session-dead token renewal with
 * vault write-back, and Trae function fallback. No real network.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/core/types.js";
import { readPluginCredential } from "../src/server/extensions.js";
import { buildBrowserTools } from "../src/tools/browser.js";
import { TraeAdapter } from "../src/llm/trae.js";
import { WorkbuddyAdapter } from "../src/llm/workbuddy.js";

function fakeJwt(claims: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return `${enc({ alg: "none" })}.${enc(claims)}.sig`;
}

function makeCfg(over: Partial<Config>): Config {
  return {
    apiKey: "tok",
    baseURL: "https://copilot.tencent.com/v2",
    model: "hy4",
    streamIdleTimeoutMs: 5000,
    ...over,
  } as unknown as Config;
}

function sse(text: string): Response {
  const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`;
  return new Response(chunk, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function drain(
  gen: AsyncGenerator<unknown, { content: string | null }, void>,
): Promise<{ content: string | null }> {
  let r = await gen.next();
  while (!r.done) r = await gen.next();
  return r.value as { content: string | null };
}

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WorkbuddyAdapter", () => {
  it("sends the DSH chat contract: identity headers, conversation triple, system head", async () => {
    const token = fakeJwt({ sub: "u-123", exp: Math.floor(Date.now() / 1000) + 3600 });
    const calls: Captured[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body: string }) => {
        calls.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        });
        return sse("你好");
      }),
    );
    const adapter = new WorkbuddyAdapter(makeCfg({ apiKey: token }));
    const done = await drain(
      adapter.stream(
        [{ role: "user", content: "你好" }],
        [],
        new AbortController().signal,
      ),
    );
    expect(done.content).toBe("你好");
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe("https://copilot.tencent.com/v2/chat/completions");
    expect(call.headers["Authorization"]).toBe(`Bearer ${token}`);
    expect(call.headers["X-User-Id"]).toBe("u-123");
    expect(call.headers["X-Product"]).toBe("SaaS");
    expect(call.headers["User-Agent"]).toContain("CodeBuddy");
    expect(call.headers["X-Conversation-ID"]).toBeTypeOf("string");
    expect(call.headers["X-Conversation-Request-ID"]).toBeTypeOf("string");
    expect(call.headers["X-Conversation-Message-ID"]).toBeTypeOf("string");
    expect(call.body["stream"]).toBe(true);
    expect(call.body["stream_options"]).toBeUndefined();
    expect(call.body["thinking"]).toBeUndefined();
    const messages = call.body["messages"] as Array<Record<string, unknown>>;
    expect(messages[0]?.["role"]).toBe("system");
    expect(messages[1]?.["role"]).toBe("user");
  });

  it("refreshes once on a session-dead 401, retries, and persists rotated tokens to the vault", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wb-vault-"));
    const vault = join(dir, "account.json");
    const oldToken = fakeJwt({ sub: "u-9", exp: Math.floor(Date.now() / 1000) + 3600 });
    const newToken = fakeJwt({ sub: "u-9", exp: Math.floor(Date.now() / 1000) + 7200 });
    writeFileSync(
      vault,
      JSON.stringify({ auth: { accessToken: oldToken, refreshToken: "r-old" } }),
      "utf8",
    );
    const calls: Captured[] = [];
    let chatAttempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body?: string }) => {
        const u = String(url);
        calls.push({
          url: u,
          headers: init.headers,
          body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {},
        });
        if (u.includes("/v2/plugin/auth/token/refresh")) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: { accessToken: newToken, refreshToken: "r-new", expiresIn: 3600 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        chatAttempts += 1;
        if (chatAttempts === 1) {
          return new Response("Offline user session not found", { status: 401 });
        }
        return sse("续期成功");
      }),
    );
    try {
      const adapter = new WorkbuddyAdapter(makeCfg({ apiKey: oldToken }), {
        refreshToken: "r-old",
        authFile: vault,
        accessField: "auth.accessToken",
        refreshField: "auth.refreshToken",
      });
      const done = await drain(
        adapter.stream(
          [{ role: "user", content: "hi" }],
          [],
          new AbortController().signal,
        ),
      );
      expect(done.content).toBe("续期成功");
      expect(chatAttempts).toBe(2);
      const refreshCall = calls.find((c) => c.url.includes("/token/refresh"))!;
      expect(refreshCall.headers["X-Refresh-Token"]).toBe("r-old");
      expect(refreshCall.headers["Authorization"]).toBeUndefined();
      const chatCalls = calls.filter((c) => c.url.includes("/chat/completions"));
      expect(chatCalls[1]?.headers["Authorization"]).toBe(`Bearer ${newToken}`);
      const persisted = JSON.parse(readFileSync(vault, "utf8")) as {
        auth: { accessToken: string; refreshToken: string };
      };
      expect(persisted.auth.accessToken).toBe(newToken);
      expect(persisted.auth.refreshToken).toBe("r-new");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replaces image blocks with the omitted placeholder for text-only models", async () => {
    const calls: Captured[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body: string }) => {
        calls.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        });
        return sse("收到");
      }),
    );
    const adapter = new WorkbuddyAdapter(
      makeCfg({
        apiKey: fakeJwt({ sub: "u-1", exp: Math.floor(Date.now() / 1000) + 3600 }),
        supportsImages: false,
      }),
    );
    const done = await drain(
      adapter.stream(
        [
          {
            role: "user",
            content: [
              {
                type: "image",
                data: Buffer.from("fake-png-bytes").toString("base64"),
                mimeType: "image/png",
              },
              { type: "text", text: "看图" },
            ],
          },
        ],
        [],
        new AbortController().signal,
      ),
    );
    expect(done.content).toBe("收到");
    const bodyJson = JSON.stringify(calls[0]?.body);
    expect(bodyJson).toContain("[image omitted because this model accepts text only");
    expect(bodyJson).not.toContain("data:image/png");
    expect(bodyJson).not.toContain("ZmFrZS1wbmc=");
  });
});

describe("TraeAdapter", () => {
  it("falls back from solo_work_lite to solo_work_remote on a pre-stream rejection", async () => {
    const calls: Captured[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body: string }) => {
        calls.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        });
        if (calls.length === 1) {
          return new Response("4001 config not callable under this function", {
            status: 400,
          });
        }
        return sse("trae ok");
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "doubao-seed-1-6",
      }),
    );
    const done = await drain(
      adapter.stream(
        [{ role: "user", content: "hi" }],
        [],
        new AbortController().signal,
      ),
    );
    expect(done.content).toBe("trae ok");
    expect(calls.map((c) => c.body["function"])).toEqual([
      "solo_work_lite",
      "solo_work_remote",
    ]);
    expect(calls[0]?.url).toContain("/api/agent/v3/llm_utils_chat");
    expect(calls[0]?.headers["Authorization"]).toMatch(/^Cloud-IDE-JWT /);
  });

  it("handles named SSE events: pre-stream error falls back to solo_work_remote, output events stream text", async () => {
    const calls: Captured[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body: string }) => {
        calls.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        });
        if (calls.length === 1) {
          return new Response(
            'id:1\nevent:error\ndata:{"code":4001,"message":"param invalid"}\n\nid:2\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        return new Response(
          'id:1\nevent:output\ndata:{"response":"收","reasoning_content":"想","tool_calls":null}\n\nid:2\nevent:output\ndata:{"response":"到","reasoning_content":"","tool_calls":null}\n\nid:3\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "glm-5.2",
      }),
    );
    const done = await drain(
      adapter.stream(
        [{ role: "user", content: "hi" }],
        [],
        new AbortController().signal,
      ),
    );
    expect(done.content).toBe("收到");
    expect(calls.map((c) => c.body["function"])).toEqual([
      "solo_work_lite",
      "solo_work_remote",
    ]);
  });

  it("maps UI reasoning levels to Trae wire names (low→light, max→extra_high)", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: { body: string }) => {
        bodies.push(JSON.parse(init.body) as Record<string, unknown>);
        return new Response(
          'id:1\nevent:output\ndata:{"response":"好","tool_calls":null}\n\nid:2\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "glm-5.2",
      }),
    );
    await drain(
      adapter.stream([{ role: "user", content: "hi" }], [], new AbortController().signal, {
        reasoningEffort: "low",
      }),
    );
    await drain(
      adapter.stream([{ role: "user", content: "hi" }], [], new AbortController().signal, {
        reasoningEffort: "max",
      }),
    );
    expect(bodies[0]?.["reasoning_effort"]).toBe("light");
    expect(bodies[1]?.["reasoning_effort"]).toBe("extra_high");
  });

  it("always degrades images to the DSH placeholder (llm_utils_chat rejects inline data URIs on the CN gateway, live-probed)", async () => {
    let sentBody: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: { body: string }) => {
        sentBody = JSON.parse(init.body) as Record<string, unknown>;
        return new Response(
          'id:1\nevent:output\ndata:{"response":"收到","tool_calls":null}\n\nid:2\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "test-vision-model",
        supportsImages: true,
      } as Partial<Config>),
    );
    const messages = [
      { role: "tool", tool_call_id: "c1", content: [{ type: "text", text: "shot" }, { type: "image", data: "ZmFrZS1qcGc=", mimeType: "image/jpeg" }] },
    ] as never[];
    await drain(adapter.stream(messages, [], new AbortController().signal));
    const bodyJson = JSON.stringify(sentBody);
    // Even flagged-multimodal: no inline image reaches the wire in any
    // shape (internal block, image_url data URI) — both are 4001'd.
    expect(bodyJson).toContain("[image omitted because this model accepts text only");
    expect(bodyJson).not.toContain("data:image/jpeg");
    expect(bodyJson).not.toContain("ZmFrZS1qcGc=");
    expect(bodyJson).not.toContain('"type":"image"');
    expect(bodyJson).not.toContain('"mimeType"');
    expect(bodyJson).not.toContain("image_url");
  });

  it("replaces images with the DSH placeholder when the model is not confirmed multimodal", async () => {
    let sentBody: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: { body: string }) => {
        sentBody = JSON.parse(init.body) as Record<string, unknown>;
        return new Response(
          'id:1\nevent:output\ndata:{"response":"收到","tool_calls":null}\n\nid:2\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "test-textonly-model",
        supportsImages: false,
      } as Partial<Config>),
    );
    const messages = [
      { role: "user", content: [{ type: "text", text: "看图" }, { type: "image", data: "ZmFrZS1wbmc=", mimeType: "image/png" }] },
    ] as never[];
    await drain(adapter.stream(messages, [], new AbortController().signal));
    const bodyJson = JSON.stringify(sentBody);
    expect(bodyJson).toContain("[image omitted because this model accepts text only");
    expect(bodyJson).not.toContain("data:image/png");
    expect(bodyJson).not.toContain("ZmFrZS1wbmc=");
  });

  it("poisoned-history regression: a tool-result screenshot in history goes out as placeholder text only", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: { body: string }) => {
        bodies.push(JSON.parse(init.body) as Record<string, unknown>);
        if (bodies.length === 1) {
          return new Response(
            'id:1\nevent:error\ndata:{"code":4001,"message":"param is invalid"}\n\nid:2\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        return new Response(
          'id:1\nevent:output\ndata:{"response":"收到","tool_calls":null}\n\nid:2\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "test-flagged-vision-model",
        supportsImages: true,
      } as Partial<Config>),
    );
    // History shape from a real computer_screenshot turn: the image
    // rides in the tool result and replays on every later turn.
    const messages = [
      { role: "user", content: "截个图看看" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", name: "computer_screenshot", arguments: "{}" }],
      },
      {
        role: "tool",
        tool_call_id: "c1",
        content: [
          { type: "text", text: "截图已保存" },
          { type: "image", data: "ZmFrZS1wbmc=", mimeType: "image/png" },
        ],
      },
      { role: "user", content: "只回复两个字：收到" },
    ] as never[];
    const done = await drain(adapter.stream(messages, [], new AbortController().signal));
    expect(done.content).toBe("收到");
    // First attempt is the canned pre-stream 4001 (lite), second call
    // is the remote fallback — neither may carry image bytes.
    expect(bodies.length).toBe(2);
    for (const b of bodies) {
      const s = JSON.stringify(b);
      expect(s).toContain("[image omitted because this model accepts text only");
      expect(s).not.toContain("data:image/png");
      expect(s).not.toContain("ZmFrZS1wbmc=");
      expect(s).not.toContain("mimeType");
    }
  });

  it("retries transient transport failures on the same function, then succeeds", async () => {
    const calls: Captured[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body: string }) => {
        calls.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        });
        if (calls.length <= 2) {
          const cause = Object.assign(
            new Error("Client network socket disconnected before secure TLS connection was established"),
            { code: "ECONNRESET" },
          );
          throw Object.assign(new TypeError("fetch failed"), { cause });
        }
        return sse("trae ok");
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "deepseek-v4.1-flash",
      }),
    );
    adapter.retryDelaysMs = [1, 1, 1, 1];
    const retries: Array<[number, number, number, number | undefined]> = [];
    adapter.onRetry = (attempt, maxRetries, delayMs, status) => {
      retries.push([attempt, maxRetries, delayMs, status]);
    };
    const done = await drain(
      adapter.stream(
        [{ role: "user", content: "hi" }],
        [],
        new AbortController().signal,
      ),
    );
    expect(done.content).toBe("trae ok");
    // Same SOLO function retried — the roster only advances once the
    // per-function budget is exhausted.
    expect(calls.map((c) => c.body["function"])).toEqual([
      "solo_work_lite",
      "solo_work_lite",
      "solo_work_lite",
    ]);
    expect(retries).toEqual([
      [1, 4, 1, undefined],
      [2, 4, 1, undefined],
    ]);
  });

  it("gives up after the full transport budget across both SOLO functions", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        const cause = Object.assign(new Error("getaddrinfo ENOTFOUND trae-api-cn.mchost.guru"), {
          code: "ENOTFOUND",
        });
        throw Object.assign(new TypeError("fetch failed"), { cause });
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "deepseek-v4.1-flash",
      }),
    );
    adapter.retryDelaysMs = [1, 1, 1, 1];
    let retryEvents = 0;
    adapter.onRetry = () => {
      retryEvents++;
    };
    await expect(
      drain(
        adapter.stream(
          [{ role: "user", content: "hi" }],
          [],
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow(/transport error/);
    // (1 initial + 4 retries) × 2 functions, then the real error surfaces.
    expect(calls).toBe(10);
    expect(retryEvents).toBe(8);
  });

  it("retries transient HTTP statuses (503) on the same function", async () => {
    const calls: Captured[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body: string }) => {
        calls.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        });
        if (calls.length === 1) {
          return new Response("gateway busy", { status: 503 });
        }
        return sse("trae ok");
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "deepseek-v4.1-flash",
      }),
    );
    adapter.retryDelaysMs = [1, 1, 1, 1];
    const retries: Array<[number, number, number, number | undefined]> = [];
    adapter.onRetry = (attempt, maxRetries, delayMs, status) => {
      retries.push([attempt, maxRetries, delayMs, status]);
    };
    const done = await drain(
      adapter.stream(
        [{ role: "user", content: "hi" }],
        [],
        new AbortController().signal,
      ),
    );
    expect(done.content).toBe("trae ok");
    expect(calls.map((c) => c.body["function"])).toEqual([
      "solo_work_lite",
      "solo_work_lite",
    ]);
    expect(retries).toEqual([[1, 4, 1, 503]]);
  });

  it("never retries 402 Insufficient Balance (one shot per function, then fails)", async () => {
    const calls: Captured[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init: { headers: Record<string, string>; body: string }) => {
        calls.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        });
        return new Response("402 Insufficient Balance", { status: 402 });
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "deepseek-v4.1-flash",
      }),
    );
    adapter.retryDelaysMs = [1, 1, 1, 1];
    let retryEvents = 0;
    adapter.onRetry = () => {
      retryEvents++;
    };
    await expect(
      drain(
        adapter.stream(
          [{ role: "user", content: "hi" }],
          [],
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow(/HTTP 402/);
    expect(calls.map((c) => c.body["function"])).toEqual([
      "solo_work_lite",
      "solo_work_remote",
    ]);
    expect(retryEvents).toBe(0);
  });
});

describe("multi-turn tool history wire shape", () => {
  const history = [
    { role: "system", content: "You are helpful." },
    { role: "user", content: "看一下页面" },
    {
      role: "assistant",
      content: null,
      reasoning_content: "secret reasoning",
      tool_calls: [
        { id: "c1", name: "browser_navigate", arguments: '{"url":"https://example.com"}' },
      ],
    },
    { role: "tool", tool_call_id: "c1", content: "当前页面：Example" },
  ] as never[];

  it("Trae: flat tool calls become function_call nests and reasoning_content is stripped", async () => {
    let sentBody: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: { body: string }) => {
        sentBody = JSON.parse(init.body) as Record<string, unknown>;
        return new Response(
          'id:1\nevent:output\ndata:{"response":"收到","tool_calls":null}\n\nid:2\nevent:done\ndata:{"finish_reason":"stop"}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );
    const adapter = new TraeAdapter(
      makeCfg({
        apiKey: fakeJwt({ id: "u-77" }),
        baseURL: "https://trae-api-cn.mchost.guru",
        model: "glm-5.2",
      }),
    );
    const done = await drain(adapter.stream(history, [], new AbortController().signal));
    expect(done.content).toBe("收到");
    const msgs = sentBody?.["messages"] as Array<Record<string, unknown>>;
    const assistant = msgs.find((m) => m["role"] === "assistant")!;
    expect(assistant["reasoning_content"]).toBeUndefined();
    const tcs = assistant["tool_calls"] as Array<Record<string, unknown>>;
    expect(tcs[0]?.["id"]).toBe("c1");
    expect((tcs[0]?.["function_call"] as Record<string, unknown>)?.["name"]).toBe(
      "browser_navigate",
    );
    const tool = msgs.find((m) => m["role"] === "tool")!;
    expect(tool["tool_call_id"]).toBe("c1");
  });

  it("Workbuddy: flat tool calls become nested function calls and reasoning_content is stripped", async () => {
    let sentBody: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: { body: string }) => {
        sentBody = JSON.parse(init.body) as Record<string, unknown>;
        return sse("收到");
      }),
    );
    const adapter = new WorkbuddyAdapter(
      makeCfg({
        apiKey: fakeJwt({ sub: "u-1", exp: Math.floor(Date.now() / 1000) + 3600 }),
      }),
    );
    const done = await drain(adapter.stream(history, [], new AbortController().signal));
    expect(done.content).toBe("收到");
    const msgs = sentBody?.["messages"] as Array<Record<string, unknown>>;
    const assistant = msgs.find((m) => m["role"] === "assistant")!;
    expect(assistant["reasoning_content"]).toBeUndefined();
    const tcs = assistant["tool_calls"] as Array<Record<string, unknown>>;
    expect((tcs[0]?.["function"] as Record<string, unknown>)?.["name"]).toBe(
      "browser_navigate",
    );
  });
});

describe("readPluginCredential (multi-account files)", () => {
  it("picks the unexpired credential instead of blindly taking credentials[0]", () => {
    const file = join(homedir(), ".wb-test-auth.json");
    writeFileSync(
      file,
      JSON.stringify({
        credentials: [
          { accessToken: "expired", refreshToken: "r1", expiresAtMs: 1000 },
          {
            accessToken: "valid",
            expiresAtMs: 4102444800000,
            host: "https://api.trae.cn",
            edition: "solo",
            userId: "u-1",
          },
        ],
      }),
      "utf8",
    );
    try {
      const cred = readPluginCredential({
        file: "~/.wb-test-auth.json",
        format: "json",
        field: "credentials.0.accessToken",
        refreshField: "credentials.0.refreshToken",
      });
      expect(cred?.accessToken).toBe("valid");
      expect(cred?.credentialIndex).toBe(1);
      expect(cred?.edition).toBe("solo");
      expect(cred?.host).toBe("https://api.trae.cn");
    } finally {
      rmSync(file, { force: true });
    }
  });
});

describe("browser tools", () => {
  it("routes navigate/snapshot/eval/screenshot through the control channel exactly once each", async () => {
    const ops: Array<{ op: string; args?: Record<string, unknown> }> = [];
    const control = async (op: string, args?: Record<string, unknown>) => {
      ops.push({ op, args });
      if (op === "navigate" || op === "back") {
        return { url: "https://example.com/", title: "Example", loading: false };
      }
      if (op === "snapshot") {
        return {
          url: "https://example.com/",
          title: "Example",
          text: "正文内容",
          elements: [{ i: 0, tag: "a", text: "链接", href: "https://example.com/x" }],
        };
      }
      if (op === "eval") return { result: "clicked" };
      if (op === "screenshot") return { path: "C:\\shots\\browser-1.png" };
      return {};
    };
    const tools = buildBrowserTools(control);
    const byName = new Map(tools.map((t) => [t.name, t]));
    // Full-access ctx: eval/private-navigate gates pass without prompts.
    const ctx = {
      permissionMode: "danger-full-access",
      askApproval: async () => ({ decision: "accept" }),
    } as never;

    const nav = await byName.get("browser_navigate")!.execute({ url: "example.com" }, ctx);
    expect(nav.content).toContain("Example");
    expect(nav.content).toContain("https://example.com/");

    const snap = await byName.get("browser_snapshot")!.execute({}, ctx);
    expect(snap.content).toContain("正文内容");
    expect(snap.content).toContain("[0]");

    const ev = await byName.get("browser_eval")!.execute({ code: "1+1" }, ctx);
    expect(ev.content).toBe("clicked");

    const shot = await byName.get("browser_screenshot")!.execute({}, ctx);
    expect(shot.content).toContain("browser-1.png");

    const hist = await byName.get("browser_history")!.execute({ action: "back" }, ctx);
    expect(hist.content).toContain("https://example.com/");

    expect(ops.map((o) => o.op)).toEqual([
      "navigate",
      "snapshot",
      // browser_eval first reads page state so its approval scope can
      // bind to the page origin (audit M3).
      "state",
      "eval",
      "screenshot",
      "back",
    ]);
  });

  it("surfaces control errors as error results instead of throwing", async () => {
    const tools = buildBrowserTools(async () => ({ error: "browser control timed out" }));
    const tool = tools.find((t) => t.name === "browser_navigate")!;
    const res = await tool.execute({ url: "example.com" }, undefined as never);
    expect(res.isError).toBe(true);
    expect(res.content).toContain("timed out");
  });
});
