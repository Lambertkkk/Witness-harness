/**
 * ADR 0022: one API key unlocks every model on its endpoint.
 */
import { describe, it, expect } from "vitest";
import {
  builtinModels,
  defaultModelFor,
  fetchModels,
  inferProvider,
  normalizeModelId,
  resolveModel,
  validModelId,
} from "../src/core/models.js";
import { switchProvider } from "../src/core/config.js";
import { loadConfig } from "../src/core/config.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("Model catalog (ADR 0022)", () => {
  it("lists BOTH providers and the full DeepSeek family", () => {
    const ids = builtinModels().map((m) => m.id);
    expect(ids).toContain("LongCat-2.5");
    expect(ids).toContain("deepseek-flash");
    expect(ids).toContain("deepseek-v4-pro");
    expect(ids).toContain("deepseek-chat");
    expect(ids).toContain("deepseek-reasoner");
    expect(ids).toContain("gpt-5-mini");
    expect(ids).toContain("anthropic/claude-sonnet-4.5");
    expect(ids).toContain("qwen2.5-coder:14b");
    expect(
      builtinModels().every((m) =>
        ["deepseek", "longcat", "opencode-go", "openai", "openrouter", "siliconflow", "ollama"].includes(
          m.provider,
        ),
      ),
    ).toBe(true);
  });

  it("resolves provider keywords to their default model", () => {
    expect(resolveModel("deepseek", "longcat")).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
    });
    expect(resolveModel("longcat", "deepseek")).toEqual({
      provider: "longcat",
      model: "LongCat-2.5",
    });
    expect(defaultModelFor("deepseek")).toBe("deepseek-flash");
    expect(defaultModelFor("longcat")).toBe("LongCat-2.5");
  });

  it("resolves friendly aliases to official API ids", () => {
    expect(normalizeModelId("v4.1")).toBe("deepseek-flash");
    expect(normalizeModelId("V4.1Flash")).toBe("deepseek-flash");
    expect(normalizeModelId("flash")).toBe("deepseek-flash");
    // Display name canonicalizes back to the wire id the API accepts.
    expect(normalizeModelId("deepseek-v4.1-flash")).toBe("deepseek-flash");
    expect(normalizeModelId("pro")).toBe("deepseek-v4-pro");
    expect(resolveModel("v4.1", "longcat").provider).toBe("deepseek");
    expect(resolveModel("pro", "deepseek").model).toBe("deepseek-v4-pro");
  });

  it("keeps an arbitrary NEW model id verbatim (forward compatible)", () => {
    expect(resolveModel("deepseek-v5-ultra", "deepseek").model).toBe(
      "deepseek-v5-ultra",
    );
    expect(resolveModel("LongCat-3.0", "deepseek")).toEqual({
      provider: "longcat",
      model: "LongCat-3.0",
    });
    expect(resolveModel("my-custom-model", "longcat").provider).toBe("longcat");
  });

  it("infers provider from the id, with a safe fallback", () => {
    expect(inferProvider("deepseek-v4-pro", "longcat")).toBe("deepseek");
    expect(inferProvider("LongCat-9", "deepseek")).toBe("longcat");
    expect(inferProvider("unknown", "longcat")).toBe("longcat");
  });

  it("rejects control chars / whitespace / shell-ish model ids", () => {
    for (const bad of ["", "a b", "a\nb", "a`b", "a'b", "x".repeat(129)])
      expect(validModelId(bad)).toBe(false);
    expect(validModelId("deepseek-v4.1-flash")).toBe(true);
  });

  it("REGRESSION: switching model keeps the SAME key and endpoint", () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-models-"));
    const cfg = loadConfig({ cwd: dir, workspaceRoot: dir, apiKey: "sk-same" });
    const next = switchProvider(cfg, cfg.provider, "deepseek-v4-pro");
    expect(next.model).toBe("deepseek-v4-pro");
    expect(next.apiKey).toBe(cfg.apiKey);
    expect(next.baseURL).toBe(cfg.baseURL);
    expect(next.provider).toBe(cfg.provider);
  });

  it("REGRESSION: switching provider never carries the other key over", () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-models-"));
    // loadConfig() loads .env from the repo root, so clearing process.env is
    // not enough to isolate this test. What matters is the SECURITY invariant:
    // the LongCat key must never be carried over to a DeepSeek request.
    const cfg = loadConfig({
      cwd: dir,
      workspaceRoot: dir,
      provider: "longcat",
      apiKey: "ak-longcat",
    });
    const next = switchProvider(cfg, "deepseek", "deepseek-v4-pro");
    expect(next.model).toBe("deepseek-v4-pro");
    expect(next.provider).toBe("deepseek");
    expect(next.apiKey).not.toBe("ak-longcat");
    expect(next.baseURL).not.toBe(cfg.baseURL); // endpoint re-derived too
  });

  it("ADR 0036: parses thinkingMode on/off/auto", () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-models-"));
    const c1 = loadConfig({ cwd: dir, workspaceRoot: dir, thinkingMode: "auto" });
    expect(c1.thinkingMode).toBe("auto");
    const c2 = loadConfig({ cwd: dir, workspaceRoot: dir, thinkingMode: "off" });
    expect(c2.thinkingMode).toBe("off");
  });
});

describe("GET /models discovery", () => {
  it("returns [] on a failed endpoint (offline must not block /model)", async () => {
    expect(await fetchModels("http://127.0.0.1:1", "sk-x", 200)).toEqual([]);
  });

  it("parses OpenAI-style {data:[{id}]} and de-dupes", async () => {
    let seen = "";
    const original = globalThis.fetch;
    globalThis.fetch = (async (u: string | URL | Request) => {
      seen = String(u);
      return new Response(
        JSON.stringify({
          data: [
            { id: "deepseek-flash" },
            { id: "new-model" },
            { id: "new-model" },
            { id: "" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      const ids = await fetchModels("https://api.example.com/v1/", "sk-x");
      expect(seen).toBe("https://api.example.com/v1/models");
      expect(ids).toEqual(["deepseek-flash", "new-model"]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("returns [] for a non-2xx response", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response("nope", { status: 401 })) as typeof fetch;
    try {
      expect(await fetchModels("https://api.example.com", "sk-x")).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
