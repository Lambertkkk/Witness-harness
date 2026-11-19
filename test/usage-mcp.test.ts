/**
 * ADR 0028 — spend accounting must include sub-agents, and MCP request timeouts
 * must be configurable.
 */
import { describe, it, expect, afterEach } from "vitest";
import { UsageTracker } from "../src/core/usage.js";
import { mcpTimeoutMs } from "../src/core/mcp.js";

describe("UsageTracker.merge (ADR 0028)", () => {
  it("adds a child tracker's tokens and cost to the parent", () => {
    const parent = new UsageTracker();
    const child = new UsageTracker();
    parent.record("deepseek-flash", 1000, 500, 0);
    child.record("deepseek-flash", 2000, 800, 200);

    const before = parent.get();
    parent.merge(child.get());
    const after = parent.get();

    expect(after.inputTokens).toBe(before.inputTokens + 2000);
    expect(after.outputTokens).toBe(before.outputTokens + 800);
    expect(after.cachedTokens).toBe(before.cachedTokens + 200);
    expect(after.totalTokens).toBe(before.totalTokens + 2800);
    // Cost must grow too, otherwise /status would show a smaller bill than the
    // token counts imply.
    expect(after.estimatedCost).toBeGreaterThan(before.estimatedCost);
  });

  it("is idempotent only per call: merging the same snapshot twice double-counts", () => {
    // Documents the contract — callers merge exactly once per child.
    const parent = new UsageTracker();
    const child = new UsageTracker();
    child.record("deepseek-flash", 100, 50);
    parent.merge(child.get());
    parent.merge(child.get());
    expect(parent.get().inputTokens).toBe(200);
  });

  it("merging an empty snapshot changes nothing", () => {
    const parent = new UsageTracker();
    parent.record("deepseek-flash", 10, 5);
    const before = parent.get();
    parent.merge(new UsageTracker().get());
    expect(parent.get()).toEqual(before);
  });
});

describe("mcpTimeoutMs (ADR 0028)", () => {
  const orig = process.env.HARNESS_MCP_TIMEOUT_MS;
  afterEach(() => {
    if (orig === undefined) delete process.env.HARNESS_MCP_TIMEOUT_MS;
    else process.env.HARNESS_MCP_TIMEOUT_MS = orig;
  });

  it("defaults to 60s, not the old hardcoded 10s", () => {
    delete process.env.HARNESS_MCP_TIMEOUT_MS;
    expect(mcpTimeoutMs()).toBe(60_000);
  });

  it("honours the env override", () => {
    process.env.HARNESS_MCP_TIMEOUT_MS = "120000";
    expect(mcpTimeoutMs()).toBe(120_000);
  });

  it("ignores nonsense values instead of disabling the watchdog", () => {
    for (const bad of ["", "abc", "0", "-5"]) {
      process.env.HARNESS_MCP_TIMEOUT_MS = bad;
      expect(mcpTimeoutMs(), bad).toBe(60_000);
    }
  });
});
