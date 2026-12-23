"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createRemoteBridge } = require("../src/bridge.cjs");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeout = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = fn();
    if (value) return value;
    await wait(20);
  }
  throw new Error("timed out waiting for condition");
}

async function setup(t, respond, extraOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "witness-remote-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const written = [];
  let nextResponder = respond || (() => null);
  const bridge = createRemoteBridge({
    userDataDir: dir,
    ports: { publicPort: 0, adminPort: 0 },
    isServerAvailable: () => true,
    ...extraOptions,
    sendToServer(line) {
      const msg = JSON.parse(line);
      written.push(msg);
      const replies = nextResponder(msg) || [];
      queueMicrotask(() => {
        for (const reply of replies) bridge.handleServerLine(JSON.stringify(reply));
      });
      return true;
    },
  });
  await bridge.start();
  const adminPort = bridge.getAdminPort();
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, "remote-access.json"), "utf8"));
  const admin = async (method, pathname, body) => {
    const res = await fetch(`http://127.0.0.1:${adminPort}${pathname}`, {
      method,
      headers: {
        "x-witness-admin": cfg.adminToken,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  if (!bridge.getPublicPort()) {
    const enabled = await admin("POST", "/admin/power", { enabled: true });
    assert.equal(enabled.status, 200);
  }
  const publicPort = bridge.getPublicPort();
  const configured = await admin("POST", "/admin/config", {
    publicUrl: `http://127.0.0.1:${publicPort}`,
  });
  assert.equal(configured.status, 200);
  t.after(() => bridge.stop());
  return {
    dir,
    bridge,
    written,
    admin,
    publicUrl: `http://127.0.0.1:${publicPort}`,
    setResponder(fn) {
      nextResponder = fn;
    },
    api(pathname, init = {}, token) {
      return fetch(`${this.publicUrl}${pathname}`, {
        ...init,
        headers: {
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(init.headers || {}),
        },
      });
    },
  };
}

async function pair(ctx, name = "Pixel 10") {
  const made = await ctx.admin("POST", "/admin/pair/new", {});
  assert.equal(made.status, 200);
  const res = await ctx.api("/v1/pair", {
    method: "POST",
    body: JSON.stringify({ code: made.body.code, deviceName: name }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  return { ...body, pairing: made.body };
}

function openSse(url, token) {
  const events = [];
  let buffer = "";
  let status = 0;
  const req = http.get(
    url,
    { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } },
    (res) => {
      status = res.statusCode || 0;
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buffer += chunk;
        let at;
        while ((at = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data:")) continue;
            try {
              events.push(JSON.parse(line.slice(5).trim()));
            } catch {
              /* malformed frame belongs to no test */
            }
          }
        }
      });
    },
  );
  req.on("error", () => {});
  return {
    events,
    get status() {
      return status;
    },
    close() {
      req.destroy();
    },
  };
}

test("pairing is one-time, stores only hashes, and requires a bearer token", async (t) => {
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/list") return [{ id: msg.id, result: { sessions: [{ id: "s1", title: "Demo" }] } }];
    return [];
  });
  assert.equal((await ctx.api("/v1/sessions")).status, 401);
  assert.equal((await ctx.api("/v1/sessions", {}, "wrong")).status, 401);

  const made = await ctx.admin("POST", "/admin/pair/new", {});
  assert.equal(made.status, 200);
  assert.equal(made.body.url, ctx.publicUrl);
  assert.match(made.body.payload, /^witnessremote:\/\/pair\?url=/);
  assert.match(made.body.qrDataUrl, /^data:image\/png;base64,/);
  assert.equal((await ctx.api("/v1/pair", { method: "POST", body: JSON.stringify({ code: "wrong" }) })).status, 410);

  const res = await ctx.api("/v1/pair", {
    method: "POST",
    body: JSON.stringify({ code: made.body.code, deviceName: "Pixel 10" }),
  });
  assert.equal(res.status, 200);
  const paired = await res.json();
  assert.ok(paired.token.length > 30);
  assert.equal((await ctx.api("/v1/pair", { method: "POST", body: JSON.stringify({ code: made.body.code }) })).status, 410);

  const cfgText = fs.readFileSync(path.join(ctx.dir, "remote-access.json"), "utf8");
  assert.ok(!cfgText.includes(paired.token), "raw device token must not be on disk");
  assert.ok(!cfgText.includes(made.body.code), "raw pairing code must not be on disk");

  const sessions = await ctx.api("/v1/sessions", {}, paired.token);
  assert.equal(sessions.status, 200);
  assert.deepEqual((await sessions.json()).sessions, [{ id: "s1", title: "Demo" }]);
});

test("SSE carries live updates and pending approvals; decisions resolve on both sides", async (t) => {
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/resume") return [{ id: msg.id, result: { sessionId: "s1", replayed: 1 } }];
    if (msg.method === "session/prompt") return [{ id: msg.id, result: { accepted: true } }];
    if (msg.method === "session/cancel") return [{ id: msg.id, result: {} }];
    return [];
  });
  const device = await pair(ctx);
  const sse = openSse(`${ctx.publicUrl}/v1/events`, device.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200 && sse.events.some((e) => e.method === "remote/hello"));

  ctx.bridge.handleServerLine(
    JSON.stringify({
      method: "session/update",
      params: { sessionId: "s1", seq: 1, update: { type: "text_delta", delta: "hello" } },
    }),
  );
  await waitFor(() => sse.events.some((e) => e.params?.update?.delta === "hello"));

  ctx.bridge.handleServerLine(
    JSON.stringify({
      id: "approval-c1-1",
      method: "session/request_permission",
      params: { sessionId: "s1", callId: "c1", name: "bash", reason: "run tests" },
    }),
  );
  await waitFor(() => sse.events.some((e) => e.method === "session/request_permission"));

  const resume = await ctx.api("/v1/sessions/resume", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1" }),
    headers: {},
  }, device.token);
  assert.equal(resume.status, 200);

  const decided = await ctx.api("/v1/approvals/decide", {
    method: "POST",
    body: JSON.stringify({ approvalId: "approval-c1-1", decision: "accept" }),
  }, device.token);
  assert.equal(decided.status, 200);
  assert.ok(ctx.written.some((e) => e.id === "approval-c1-1" && e.result?.decision === "accept"));
  await waitFor(() => sse.events.some((e) => e.method === "remote/approval_resolved" && e.params.source === "mobile"));
  assert.equal((await ctx.api("/v1/approvals/decide", {
    method: "POST",
    body: JSON.stringify({ approvalId: "approval-c1-1", decision: "decline" }),
  }, device.token)).status, 409);

  ctx.bridge.handleServerLine(
    JSON.stringify({ id: "approval-c2-2", method: "session/request_permission", params: { sessionId: "s1", callId: "c2", name: "write_file", reason: "edit" } }),
  );
  ctx.bridge.observeClientLine(JSON.stringify({ id: "approval-c2-2", result: { decision: "decline" } }));
  await waitFor(() => sse.events.some((e) => e.method === "remote/approval_resolved" && e.params.approvalId === "approval-c2-2" && e.params.source === "desktop"));

  const prompt = await ctx.api("/v1/prompt", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1", text: "continue" }),
  }, device.token);
  assert.equal(prompt.status, 200);
  const promptLine = ctx.written.find((e) => e.method === "session/prompt");
  assert.equal(promptLine.params.text, "continue");
  assert.equal(promptLine.params.model, undefined, "the phone must not override provider/model settings");
  assert.equal(promptLine.params.permission, undefined, "the phone must not broaden host permissions");
});

test("revocation and power off immediately cut live connections; admin stays on loopback", async (t) => {
  const ctx = await setup(t);
  const one = await pair(ctx, "One");
  const two = await pair(ctx, "Two");
  const sse = openSse(`${ctx.publicUrl}/v1/events`, one.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200);

  const revoked = await ctx.admin("POST", "/admin/devices/revoke", { id: one.deviceId });
  assert.equal(revoked.status, 200);
  assert.equal((await ctx.api("/v1/status", {}, one.token)).status, 401);
  assert.equal((await ctx.api("/v1/status", {}, two.token)).status, 200);

  const off = await ctx.admin("POST", "/admin/power", { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
  const closed = await fetch(`${ctx.publicUrl}/healthz`);
  assert.equal(closed.status, 503);
  assert.match((await closed.json()).error, /已关闭/);
  assert.ok(ctx.bridge.getPublicPort() > 0, "paused bridge must keep its port reserved");
  assert.equal((await ctx.admin("GET", "/admin/status")).body.enabled, false);
  const on = await ctx.admin("POST", "/admin/power", { enabled: true });
  assert.equal(on.status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${ctx.bridge.getPublicPort()}/healthz`)).status, 200);
});

test("server errors are mapped and invalid input is rejected", async (t) => {
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/prompt") {
      return [{ id: msg.id, error: { code: -32602, message: "unknown session" } }];
    }
    return [];
  });
  const device = await pair(ctx);
  const bad = await ctx.api("/v1/prompt", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1", text: "   " }),
  }, device.token);
  assert.equal(bad.status, 400);
  const upstream = await ctx.api("/v1/prompt", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1", text: "hi" }),
  }, device.token);
  assert.equal(upstream.status, 400);
  assert.equal((await upstream.json()).error, "unknown session");
});

test("desktop history replay is bracketed so phones can replace instead of append", async (t) => {
  const ctx = await setup(t);
  const device = await pair(ctx);
  const sse = openSse(`${ctx.publicUrl}/v1/events`, device.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200 && sse.events.some((e) => e.method === "remote/hello"));

  // This is what Witness' renderer writes when the user switches sessions.
  ctx.bridge.observeClientLine(JSON.stringify({
    id: 77,
    method: "session/resume",
    params: { sessionId: "s1", limit: 120 },
  }));
  ctx.bridge.handleServerLine(JSON.stringify({
    method: "session/update",
    params: { sessionId: "s1", seq: 1, update: { type: "text_delta", delta: "history line" } },
  }));
  ctx.bridge.handleServerLine(JSON.stringify({ id: 77, result: { sessionId: "s1", replayed: 1 } }));
  await waitFor(() => sse.events.some((e) => e.method === "remote/replay_finished"));
  const markers = sse.events.filter((e) =>
    e.method === "remote/replay_started" ||
    e.method === "remote/replay_finished" ||
    (e.method === "session/update" && e.params?.update?.delta === "history line"));
  assert.deepEqual(markers.map((e) => e.method), [
    "remote/replay_started",
    "session/update",
    "remote/replay_finished",
  ]);
  assert.equal(markers[1].params.update.delta, "history line");
  assert.equal(markers[2].params.ok, true);
  assert.equal(markers[2].params.sessionId, "s1");
});

test("live session summaries recover persisted title and timestamp after a restart", async (t) => {
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/list") {
      return [{ id: msg.id, result: { sessions: [{ id: "live-1", cwd: "C:/work", running: false }] } }];
    }
    return [];
  });
  const device = await pair(ctx);
  const sessionsDir = path.join(ctx.dir, "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });
  const meta = { type: "thread/meta", sessionId: "live-1", model: "m", provider: "p" };
  const user = { type: "item/user", content: "恢复后的标题" };
  const turn = { type: "turn/start" };
  const title = { type: "thread/title", title: "恢复后的标题" };
  fs.writeFileSync(
    path.join(sessionsDir, "live-1.jsonl"),
    [meta, user, turn, title].map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
  const res = await ctx.api("/v1/sessions", {}, device.token);
  const session = (await res.json()).sessions[0];
  assert.equal(session.title, "恢复后的标题");
  assert.equal(session.turnCount, 1);
  assert.ok(Date.parse(session.updatedAt) > 0);
});

test("available models follow configured desktop providers and switching is validated", async (t) => {
  let appliedSelection = null;
  let running = false;
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/list") return [{ id: msg.id, result: { sessions: running ? [{ id: "s1", running: true }] : [] } }];
    return [];
  }, {
    getModelContext: async () => ({
      prefs: { providerId: "deepseek", modelId: "deepseek-flash" },
      appliedProviders: ["deepseek"],
      customModels: { deepseek: ["deepseek-private-preview"] },
      pluginProviders: [],
      hasKeys: { deepseek: true, openai: false },
    }),
    applyModelSelection: async (selection) => {
      appliedSelection = selection;
      return { ok: true };
    },
  });
  const device = await pair(ctx);
  const sse = openSse(`${ctx.publicUrl}/v1/events`, device.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200);

  const listed = await ctx.api("/v1/models", {}, device.token);
  assert.equal(listed.status, 200);
  const modelData = await listed.json();
  assert.equal(modelData.current.label, "deepseek-v4.1-flash");
  assert.equal(modelData.current.provider, "deepseek");
  assert.ok(modelData.models.some((m) => m.id === "deepseek-reasoner" && m.provider === "deepseek"));
  assert.ok(modelData.models.some((m) => m.id === "deepseek-private-preview" && m.hint === "自定义"));
  assert.ok(!modelData.models.some((m) => m.provider === "openai"), "unconfigured providers must not be selectable");

  const rejected = await ctx.api("/v1/model", {
    method: "POST",
    body: JSON.stringify({ provider: "openai", model: "gpt-5" }),
  }, device.token);
  assert.equal(rejected.status, 409);

  running = true;
  const busy = await ctx.api("/v1/model", {
    method: "POST",
    body: JSON.stringify({ provider: "deepseek", model: "deepseek-reasoner" }),
  }, device.token);
  assert.equal(busy.status, 409);
  assert.equal(appliedSelection, null);

  running = false;
  const switched = await ctx.api("/v1/model", {
    method: "POST",
    body: JSON.stringify({ provider: "deepseek", model: "deepseek-reasoner" }),
  }, device.token);
  assert.equal(switched.status, 200);
  assert.deepEqual(appliedSelection, {
    provider: "deepseek",
    model: "deepseek-reasoner",
    label: "deepseek-reasoner",
    providerLabel: "DeepSeek",
  });
  const switchedBody = await switched.json();
  assert.equal(switchedBody.ok, true);
  await waitFor(() => sse.events.some((e) =>
    e.method === "remote/model_changed" && e.params?.modelId === "deepseek-reasoner"));
});

test("OpenCode Go models are listed and switchable when a Go key is configured", async (t) => {
  let appliedSelection = null;
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/list") return [{ id: msg.id, result: { sessions: [] } }];
    return [];
  }, {
    getModelContext: async () => ({
      prefs: { providerId: "opencode-go", modelId: "deepseek-v4.1-flash" },
      appliedProviders: [],
      customModels: {},
      pluginProviders: [],
      hasKeys: { "opencode-go": true },
    }),
    applyModelSelection: async (selection) => {
      appliedSelection = selection;
      return { ok: true };
    },
  });
  const device = await pair(ctx);

  const listed = await ctx.api("/v1/models", {}, device.token);
  assert.equal(listed.status, 200);
  const modelData = await listed.json();
  assert.equal(modelData.current.provider, "opencode-go");
  assert.equal(modelData.current.modelId, "deepseek-v4.1-flash");
  assert.ok(modelData.models.some((m) => m.id === "deepseek-v4.1-flash" && m.provider === "opencode-go"));
  assert.ok(modelData.models.some((m) => m.id === "glm-5.4" && m.provider === "opencode-go"));
  assert.ok(!modelData.models.some((m) => m.provider === "deepseek"), "unconfigured providers must not be selectable");

  const switched = await ctx.api("/v1/model", {
    method: "POST",
    body: JSON.stringify({ provider: "opencode-go", model: "glm-5.4" }),
  }, device.token);
  assert.equal(switched.status, 200);
  assert.deepEqual(appliedSelection, {
    provider: "opencode-go",
    model: "glm-5.4",
    label: "glm-5.4",
    providerLabel: "OpenCode Go",
  });
});

test("providers configured only in core config are listed (keyEnv probe)", async (t) => {
  let appliedSelection = null;
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/list") return [{ id: msg.id, result: { sessions: [] } }];
    return [];
  }, {
    getModelContext: async () => ({
      prefs: { providerId: "deepseek", modelId: "deepseek-flash" },
      appliedProviders: [],
      customModels: {},
      pluginProviders: [],
      hasKeys: {},
    }),
    coreKeyProbe: (keyEnv) => keyEnv === "OPENCODE_API_KEY",
    applyModelSelection: async (selection) => {
      appliedSelection = selection;
      return { ok: true };
    },
  });
  const device = await pair(ctx);

  const listed = await ctx.api("/v1/models", {}, device.token);
  assert.equal(listed.status, 200);
  const modelData = await listed.json();
  assert.ok(modelData.models.some((m) => m.provider === "opencode-go"), "core-configured Go must be listed");
  assert.ok(!modelData.models.some((m) => m.provider === "deepseek"), "probe-negative providers stay hidden");

  const switched = await ctx.api("/v1/model", {
    method: "POST",
    body: JSON.stringify({ provider: "opencode-go", model: "kimi-k3" }),
  }, device.token);
  assert.equal(switched.status, 200);
  assert.equal(appliedSelection.provider, "opencode-go");
  assert.equal(appliedSelection.model, "kimi-k3");
});

test("live desktop prompts reach phones and desktop list changes are announced after responses", async (t) => {
  const ctx = await setup(t);
  const device = await pair(ctx);
  const sse = openSse(`${ctx.publicUrl}/v1/events`, device.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200);

  ctx.bridge.observeClientLine(JSON.stringify({
    id: 88,
    method: "session/prompt",
    params: { sessionId: "s1", text: "来自电脑的消息" },
  }));
  await waitFor(() => sse.events.some((e) => e.method === "remote/user_prompt" && e.params?.text === "来自电脑的消息"));

  ctx.bridge.observeClientLine(JSON.stringify({
    id: 89,
    method: "witness/sessions/archive",
    params: { sessionId: "s1", archived: true },
  }));
  ctx.bridge.handleServerLine(JSON.stringify({ id: 89, result: { ok: true } }));
  await waitFor(() => sse.events.some((e) => e.method === "remote/sessions_changed" && e.params?.reason === "witness/sessions/archive"));
});

test("mobile prompts inject live user bubbles to desktop and other phones without echoing to sender", async (t) => {
  const rendered = [];
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/prompt") return [{ id: msg.id, result: { accepted: true } }];
    return [];
  }, {
    sendToRenderer: (event) => rendered.push(event),
    refreshDesktopSessions: async () => true,
  });
  const sender = await pair(ctx, "Sender");
  const other = await pair(ctx, "Other");
  const senderSse = openSse(`${ctx.publicUrl}/v1/events`, sender.token);
  const otherSse = openSse(`${ctx.publicUrl}/v1/events`, other.token);
  t.after(() => {
    senderSse.close();
    otherSse.close();
  });
  await waitFor(() => senderSse.status === 200 && otherSse.status === 200);

  const prompt = await ctx.api("/v1/prompt", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1", text: "来自手机的消息" }),
  }, sender.token);
  assert.equal(prompt.status, 200);
  await waitFor(() => otherSse.events.some((e) => e.method === "remote/user_prompt" && e.params?.text === "来自手机的消息"));
  assert.ok(!senderSse.events.some((e) => e.method === "remote/user_prompt"), "prompt sender already has a local bubble");
  const bubble = rendered.find((e) => e.method === "session/update" && e.params?.update?.type === "user_message");
  assert.equal(bubble.params.sessionId, "s1");
  assert.equal(bubble.params.update.text, "来自手机的消息");
});

test("every upload is scoped to its session and becomes a real prompt attachment", async (t) => {
  const rendered = [];
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/prompt") return [{ id: msg.id, result: { accepted: true } }];
    return [];
  }, {
    sendToRenderer: (event) => rendered.push(event),
    refreshDesktopSessions: async () => true,
  });
  const device = await pair(ctx);
  const sse = openSse(`${ctx.publicUrl}/v1/events`, device.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200);

  const fileBytes = Buffer.from("手机上传的测试文本\nline two\n", "utf8");
  const fileRes = await ctx.api("/v1/uploads?sessionId=s1&kind=file&name=" + encodeURIComponent("说明 文档.txt"), {
    method: "POST",
    body: fileBytes,
    headers: { "content-type": "text/plain" },
  }, device.token);
  assert.equal(fileRes.status, 200);
  const fileUpload = (await fileRes.json()).upload;
  assert.equal(fileUpload.kind, "file");
  assert.equal(fileUpload.name, "说明 文档.txt");

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const imageRes = await ctx.api("/v1/uploads?sessionId=s1&kind=image&name=photo.png", {
    method: "POST",
    body: png,
    headers: { "content-type": "image/png" },
  }, device.token);
  assert.equal(imageRes.status, 200);
  const imageUpload = (await imageRes.json()).upload;
  assert.equal(imageUpload.kind, "image");
  assert.ok(!Object.prototype.hasOwnProperty.call(imageUpload, "path"), "server path must stay on PC");

  const foreign = await ctx.api("/v1/prompt", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s2", text: "wrong session", attachments: [fileUpload.id] }),
  }, device.token);
  assert.equal(foreign.status, 409);

  const prompt = await ctx.api("/v1/prompt", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1", text: "请查看附件", attachments: [fileUpload.id, imageUpload.id] }),
  }, device.token);
  assert.equal(prompt.status, 200);
  const sent = ctx.written.find((m) => m.method === "session/prompt");
  assert.equal(sent.params.sessionId, "s1");
  assert.ok(sent.params.text.includes("附加上下文："));
  assert.ok(sent.params.text.includes(fileUpload.id) && sent.params.text.includes(".txt"));
  assert.equal(sent.params.attachments.length, 1);
  assert.equal(sent.params.attachments[0].kind, "image");
  assert.equal(sent.params.attachments[0].name, "photo.png");
  assert.ok(fs.existsSync(sent.params.attachments[0].path));
  assert.equal(fs.readFileSync(sent.params.attachments[0].path).length, png.length);

  const bubble = rendered.find((e) => e.params?.update?.type === "user_message");
  assert.equal(bubble.params.update.images.length, 1);
  assert.equal(bubble.params.update.images[0].mimeType, "image/png");
  assert.equal(Buffer.from(bubble.params.update.images[0].data, "base64").length, png.length);
  await wait(100);
  // Sender doesn't receive its own echo; this SSE is the only phone.
  assert.ok(!sse.events.some((e) => e.method === "remote/user_prompt"));
});

test("mobile archive persists through the shared server and refreshes the desktop sidebar", async (t) => {
  let refreshed = 0;
  const ctx = await setup(t, (msg) => {
    if (msg.method === "witness/sessions/archive") return [{ id: msg.id, result: { ok: true } }];
    return [];
  }, {
    refreshDesktopSessions: async () => {
      refreshed += 1;
      return true;
    },
  });
  const device = await pair(ctx);
  const sse = openSse(`${ctx.publicUrl}/v1/events`, device.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200);
  const response = await ctx.api("/v1/sessions/archive", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1", archived: true }),
  }, device.token);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).archived, true);
  const line = ctx.written.find((m) => m.method === "witness/sessions/archive");
  assert.deepEqual(line.params, { sessionId: "s1", archived: true });
  assert.equal(refreshed, 1);
  await wait(100);
  // The acting phone refreshes itself from the HTTP response; only other
  // devices need the push event.
  assert.ok(!sse.events.some((e) => e.method === "remote/sessions_changed"));
});

test("history replay works even when the desktop already replayed the session", async (t) => {
  let resumeCalls = [];
  const ctx = await setup(t, (msg) => {
    if (msg.method === "session/resume") {
      resumeCalls.push(msg.params);
      if (typeof msg.params.before !== "number") {
        return [{
          id: msg.id,
          result: { sessionId: "s1", replayed: 0, total: 4, hasMore: true, oldestIndex: 4 },
        }];
      }
      queueMicrotask(() => {
        ctx.bridge.handleServerLine(JSON.stringify({
          method: "session/update",
          params: {
            sessionId: "s1",
            seq: 1,
            update: { type: "user_message", text: "电脑端历史消息" },
          },
        }));
        ctx.bridge.handleServerLine(JSON.stringify({
          method: "session/update",
          params: {
            sessionId: "s1",
            seq: 2,
            update: { type: "files_created", paths: ["C:/work/report.docx"] },
          },
        }));
        ctx.bridge.handleServerLine(JSON.stringify({ id: msg.id, result: { sessionId: "s1", replayed: 4, total: 4 } }));
      });
      return [];
    }
    return [];
  });
  const device = await pair(ctx);
  const sse = openSse(`${ctx.publicUrl}/v1/events`, device.token);
  t.after(() => sse.close());
  await waitFor(() => sse.status === 200);

  const response = await ctx.api("/v1/sessions/resume", {
    method: "POST",
    body: JSON.stringify({ sessionId: "s1", limit: 120 }),
  }, device.token);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).replayed, 4);
  assert.equal(resumeCalls.length, 2);
  assert.equal(resumeCalls[1].before, 4);
  await waitFor(() => sse.events.some((e) =>
    e.params?.update?.type === "user_message" && e.params.update.text === "电脑端历史消息"));
  await waitFor(() => sse.events.some((e) =>
    e.params?.update?.type === "files_created" && e.params.update.paths?.[0] === "C:/work/report.docx"));
});

test("fresh bridge config starts with remote access disabled", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "witness-remote-default-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bridge = createRemoteBridge({
    userDataDir: dir,
    ports: { publicPort: 0, adminPort: 0 },
    isServerAvailable: () => true,
    sendToServer: () => true,
  });
  await bridge.start();
  t.after(() => bridge.stop());
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, "remote-access.json"), "utf8"));
  assert.equal(cfg.enabled, false);
  assert.equal(bridge.getPublicPort(), 0);
  const adminPort = bridge.getAdminPort();
  const status = await fetch(`http://127.0.0.1:${adminPort}/admin/status`, {
    headers: { "x-witness-admin": cfg.adminToken },
  }).then((response) => response.json());
  assert.equal(status.enabled, false);
});

test("mobile decisions cannot grant accept_session and can only answer once", async (t) => {
  const ctx = await setup(t);
  const device = await pair(ctx);
  ctx.bridge.handleServerLine(JSON.stringify({
    id: "approval-c9-1",
    method: "session/request_permission",
    params: { sessionId: "s1", callId: "c9", name: "run_script", reason: "script" },
  }));
  for (const decision of ["accept_session", "cancel", "bogus"]) {
    const rejected = await ctx.api("/v1/approvals/decide", {
      method: "POST",
      body: JSON.stringify({ approvalId: "approval-c9-1", decision }),
    }, device.token);
    assert.equal(rejected.status, 400, `mobile must reject ${decision}`);
  }
  assert.ok(!ctx.written.some((entry) => entry.id === "approval-c9-1"));
  const accepted = await ctx.api("/v1/approvals/decide", {
    method: "POST",
    body: JSON.stringify({ approvalId: "approval-c9-1", decision: "accept" }),
  }, device.token);
  assert.equal(accepted.status, 200);
  assert.ok(ctx.written.some((entry) => entry.id === "approval-c9-1" && entry.result.decision === "accept"));
  const again = await ctx.api("/v1/approvals/decide", {
    method: "POST",
    body: JSON.stringify({ approvalId: "approval-c9-1", decision: "decline" }),
  }, device.token);
  assert.equal(again.status, 409);
});

test("adminFetch only permits fixed admin routes on the loopback origin", async (t) => {
  const ctx = await setup(t);
  const good = await ctx.bridge.adminFetch("GET", "/admin/status");
  assert.equal(good.ok, true);
  for (const [method, route] of [
    ["GET", "@example.com/collect"],
    ["GET", "/admin/status?x=1"],
    ["POST", "//example.com/x"],
    ["POST", "/admin/not-a-route"],
    ["DELETE", "/admin/config"],
  ]) {
    const blocked = await ctx.bridge.adminFetch(method, route);
    assert.equal(blocked.ok, false, `${method} ${route} must be rejected`);
  }
});

test("upload paths stay inside the uploads root and reject ../session ids", async (t) => {
  const ctx = await setup(t);
  const device = await pair(ctx);
  for (const badSession of ["..", ".", "..%2Fescape", ".hidden"]) {
    const response = await ctx.api(`/v1/uploads?sessionId=${badSession}&kind=file&name=escape.txt`, {
      method: "POST",
      body: Buffer.from("x"),
    }, device.token);
    assert.equal(response.status, 400, `sessionId ${badSession} must be rejected`);
  }
  assert.equal(fs.existsSync(path.join(ctx.dir, "escape.txt")), false);
  const good = await ctx.api("/v1/uploads?sessionId=s1&kind=file&name=ok.txt", {
    method: "POST",
    body: Buffer.from("ok"),
  }, device.token);
  assert.equal(good.status, 200);
  const stored = fs.readdirSync(path.join(ctx.dir, "remote-uploads", "s1"));
  assert.equal(stored.length, 1);
});

test("upload total-size, file-count, and per-minute quotas are enforced", async (t) => {
  const makeUploader = async (limits) => {
    const ctx = await setup(t, undefined, { uploadLimits: limits });
    const device = await pair(ctx);
    return (name, bytes) => ctx.api(`/v1/uploads?sessionId=s1&kind=file&name=${name}`, {
      method: "POST",
      body: Buffer.from(bytes),
    }, device.token);
  };

  const countUpload = await makeUploader({
    maxFiles: 2,
    maxTotalBytes: 100,
    maxPerMinute: 10,
  });
  assert.equal((await countUpload("a.txt", "1")).status, 200);
  assert.equal((await countUpload("b.txt", "2")).status, 200);
  assert.equal((await countUpload("c.txt", "3")).status, 413, "file-count quota");

  const bytesUpload = await makeUploader({
    maxFiles: 10,
    maxTotalBytes: 10,
    maxPerMinute: 10,
  });
  assert.equal((await bytesUpload("a.txt", "12345")).status, 200);
  assert.equal((await bytesUpload("b.txt", "67890")).status, 200);
  assert.equal((await bytesUpload("c.txt", "x")).status, 413, "total-size quota");

  const rateUpload = await makeUploader({
    maxFiles: 10,
    maxTotalBytes: 100,
    maxPerMinute: 2,
  });
  assert.equal((await rateUpload("a.txt", "1")).status, 200);
  assert.equal((await rateUpload("b.txt", "2")).status, 200);
  assert.equal((await rateUpload("c.txt", "3")).status, 429, "per-minute rate limit");
});
