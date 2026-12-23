"use strict";

// Safe end-to-end smoke test against the running, patched Witness desktop.
// It creates a NEW empty-workspace session and asks for a single "OK" reply.
// The temporary device is revoked afterwards; no token is printed.

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const dataDir = process.env.WITNESS_REMOTE_DATA_DIR ||
  path.join(os.homedir(), "AppData", "Roaming", "witness-desktop");
const config = JSON.parse(fs.readFileSync(path.join(dataDir, "remote-access.json"), "utf8"));
const adminBase = `http://127.0.0.1:${config.adminPort}`;
const localBase = `http://127.0.0.1:${config.publicPort}`;

async function admin(method, pathname, body) {
  const response = await fetch(adminBase + pathname, {
    method,
    headers: {
      "x-witness-admin": config.adminToken,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json();
  if (!response.ok || !json.ok) throw new Error(`${pathname}: ${json.error || response.status}`);
  return json;
}

async function api(method, pathname, body, token) {
  const response = await fetch(localBase + pathname, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json();
  if (!response.ok || !json.ok) throw new Error(`${pathname}: ${json.error || response.status}`);
  return json;
}

async function main() {
  if (!process.argv.includes("--keep-url")) {
    await admin("POST", "/admin/config", { publicUrl: localBase });
  }
  const pairing = await admin("POST", "/admin/pair/new", {});
  const paired = await api("POST", "/v1/pair", {
    code: pairing.code,
    deviceName: "Bridge smoke test",
  });
  const token = paired.token;
  let sseRequest = null;
  try {
    const events = [];
    let buffer = "";
    let connected = false;
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("SSE connect timeout")), 8000);
      sseRequest = http.get(localBase + "/v1/events", {
        headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
      }, (res) => {
        if (res.statusCode !== 200) return reject(new Error(`SSE HTTP ${res.statusCode}`));
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buffer += chunk;
          let at;
          while ((at = buffer.indexOf("\n\n")) >= 0) {
            const frame = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            for (const line of frame.split("\n")) {
              if (line.startsWith("data:")) events.push(JSON.parse(line.slice(5).trim()));
            }
          }
          if (!connected && events.some((e) => e.method === "remote/hello")) {
            connected = true;
            clearTimeout(timeout);
            resolve();
          }
        });
      });
      sseRequest.on("error", reject);
    });

    const listed = await api("GET", "/v1/sessions", null, token);
    console.log(`Existing sessions visible through bridge: ${listed.sessions.length}`);

    const created = await api("POST", "/v1/sessions/new", {}, token);
    const sessionId = created.sessionId;
    console.log(`New live session: ${sessionId}`);
    await api("POST", "/v1/sessions/resume", { sessionId, limit: 20 }, token);
    const accepted = await api("POST", "/v1/prompt", {
      sessionId,
      text: "这是远程桥接的连通性测试。请只回复：OK。不要调用任何工具，也不要创建或修改任何文件。",
    }, token);
    if (!accepted.accepted) throw new Error("prompt was not accepted");
    console.log("Prompt accepted; waiting for streamed response…");

    const start = Date.now();
    let finalReason = null;
    while (Date.now() - start < 90_000) {
      const end = events.find((e) =>
        e.method === "session/update" &&
        e.params?.sessionId === sessionId &&
        e.params?.update?.type === "agent_end");
      if (end) {
        finalReason = end.params.update.reason || "completed";
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const sessionEvents = events.filter((e) => e.params?.sessionId === sessionId);
    const updates = sessionEvents.filter((e) => e.method === "session/update").map((e) => e.params.update);
    const text = updates.filter((u) => u.type === "text_delta").map((u) => u.delta).join("");
    const finalText = updates.filter((u) => u.type === "text_final").map((u) => u.text).join("");
    console.log(`SSE events for session: ${sessionEvents.length}; text_delta=${updates.filter((u) => u.type === "text_delta").length}`);
    console.log(`Streamed reply: ${JSON.stringify((finalText || text).slice(0, 200))}`);
    console.log(`agent_end reason: ${finalReason || "not received within 90s"}`);
    if (!finalReason) throw new Error("Timed out waiting for agent_end");
    if (!(finalText || text).includes("OK")) throw new Error("Expected OK from the session");
    console.log("Live bridge smoke test passed.");
  } finally {
    sseRequest?.destroy();
    await admin("POST", "/admin/devices/revoke", { id: paired.deviceId }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
