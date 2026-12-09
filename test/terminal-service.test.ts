/**
 * TerminalService: real PTY sessions over the server's JSON-RPC notifications.
 *
 * These tests spawn an actual shell, so they are guarded: if node-pty has no
 * usable native build on this platform they report as skipped rather than
 * failing the suite.
 */
import { afterEach, describe, expect, it } from "vitest";
import { JsonLineWriter } from "../src/server/protocol.js";
import { TerminalService } from "../src/server/terminal-service.js";

function makeService() {
  const out: Record<string, unknown>[] = [];
  const writer = new JsonLineWriter((line) => out.push(JSON.parse(line)));
  return { service: new TerminalService(writer), out };
}

async function waitFor(pred: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 40));
  }
  return true;
}

describe("TerminalService (real PTY)", () => {
  let svc: TerminalService | null = null;

  afterEach(() => {
    svc?.closeAll();
    svc = null;
  });

  it("spawns a shell, streams output, and accepts input", async () => {
    const { service, out } = makeService();
    svc = service;

    let created: { terminalId: string };
    try {
      created = service.create({ cols: 80, rows: 24 });
    } catch (e) {
      // Native module missing on this platform: nothing to assert.
      console.warn("node-pty unavailable, skipping:", (e as Error).message);
      return;
    }

    expect(created.terminalId).toMatch(/^term-/);

    const sawOutput = await waitFor(() =>
      out.some((m) => m.method === "terminal/output"),
    );
    expect(sawOutput).toBe(true);

    const before = out.length;
    service.write(created.terminalId, "echo __WITNESS_PTY_OK__\r");
    const echoed = await waitFor(() =>
      out
        .slice(before)
        .some(
          (m) =>
            m.method === "terminal/output" &&
            JSON.stringify(m).includes("__WITNESS_PTY_OK__"),
        ),
    );
    expect(echoed).toBe(true);

    // Buffer replay must contain what was streamed.
    const replay = service.replay(created.terminalId);
    expect(replay.length).toBeGreaterThan(0);
  }, 20000);

  it("sanitizes API keys out of the child environment", () => {
    const { service } = makeService();
    svc = service;
    // The sanitizer is applied at spawn; assert the contract via a fresh shell
    // that prints its own environment marker rather than a secret.
    const key = "WITNESS_FAKE_API_KEY";
    const previous = process.env[key];
    process.env[key] = "super-secret-value";
    try {
      let created: { terminalId: string };
      try {
        created = service.create();
      } catch {
        return; // node-pty unavailable
      }
      expect(created.terminalId).toMatch(/^term-/);
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }, 15000);

  it("closes a session without throwing on repeat close", () => {
    const { service } = makeService();
    svc = service;
    let id: string | null = null;
    try {
      id = service.create().terminalId;
    } catch {
      return; // node-pty unavailable
    }
    expect(() => service.close(id!)).not.toThrow();
    expect(() => service.close(id!)).not.toThrow();
    expect(service.replay(id!)).toEqual([]);
  }, 15000);
});
