import { describe, it, expect } from "vitest";
import {
  JsonLineReader,
  JsonLineWriter,
  isRequest,
  isNotification,
  type RpcMessage,
} from "../src/server/protocol.js";
import { AcpAdapter } from "../src/server/acp-adapter.js";

describe("stdio JSONL protocol", () => {
  it("splits newline-delimited messages", () => {
    const r = new JsonLineReader();
    const msgs = r.push(
      '{"id":1,"method":"initialize"}\n{"method":"ping"}\n{"id":2,"result":{}}',
    );
    expect(msgs).toHaveLength(2);
    expect(isRequest(msgs[0]!)).toBe(true);
    expect(isNotification(msgs[1]!)).toBe(true);
    expect(r.flush()[0]).toEqual({ id: 2, result: {} });
  });

  it("reports parse errors without throwing", () => {
    const r = new JsonLineReader();
    const msgs = r.push("not json\n");
    expect((msgs[0] as { error: { code: number } }).error.code).toBe(-32700);
  });

  it("caps every frame, including later lines and split oversized frames", () => {
    const reader = JsonLineReader as unknown as { MAX_FRAME_BYTES: number };
    const original = reader.MAX_FRAME_BYTES;
    reader.MAX_FRAME_BYTES = 80;
    try {
      const good = JSON.stringify({ id: 1, result: { ok: true } });
      const huge = JSON.stringify({ id: 2, result: "x".repeat(120) });
      const r = new JsonLineReader();
      const msgs = r.push(`${good}\n${huge}\n${good}\n`);
      expect(msgs).toHaveLength(3);
      expect((msgs[1] as { error?: { code?: number } }).error?.code).toBe(-32700);
      expect((msgs[2] as { id?: number }).id).toBe(1);

      const split = new JsonLineReader();
      const first = split.push(`${"y".repeat(100)}`);
      expect((first[0] as { error?: { code?: number } }).error?.code).toBe(-32700);
      expect(split.push(`still-oversized\n${good}\n`)).toEqual([{ id: 1, result: { ok: true } }]);
      expect(split.flush()).toEqual([]);
    } finally {
      reader.MAX_FRAME_BYTES = original;
    }
  });
});

describe("ACP adapter handshake", () => {
  it("requires initialize before session methods", async () => {
    const out: RpcMessage[] = [];
    const writer = new JsonLineWriter((line) => out.push(JSON.parse(line)));
    const adapter = new AcpAdapter(writer);
    await adapter.handle({ id: 1, method: "session/new" });
    expect((out[0] as { error: { code: number } }).error.code).toBe(-32600);
  });

  it("initializes and reports capabilities", async () => {
    const out: RpcMessage[] = [];
    const writer = new JsonLineWriter((line) => out.push(JSON.parse(line)));
    const adapter = new AcpAdapter(writer);
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    const res = out[0] as { id: number; result: { protocolVersion: number; capabilities: Record<string, unknown> } };
    expect(res.id).toBe(1);
    expect(res.result.protocolVersion).toBe(1);
    expect(res.result.capabilities.session).toMatchObject({ list: true });
  });

  it("rejects unknown methods", async () => {
    const out: RpcMessage[] = [];
    const writer = new JsonLineWriter((line) => out.push(JSON.parse(line)));
    const adapter = new AcpAdapter(writer);
    await adapter.handle({ id: 1, method: "initialize" });
    await adapter.handle({ id: 2, method: "no/such/method" });
    expect((out[1] as { error: { code: number } }).error.code).toBe(-32601);
  });
});
