import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listMcpServers, listPlugins } from "../src/server/extensions.js";
import type { Config } from "../src/core/types.js";

let dir = "";
const cfg = () => ({ workspaceRoot: dir }) as unknown as Config;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "witness-extensions-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("listMcpServers", () => {
  it("returns empty when there is no mcp.json", async () => {
    expect(await listMcpServers(cfg(), false)).toEqual({ servers: [] });
  });

  it("summarizes configured servers without leaking env values", async () => {
    mkdirSync(join(dir, ".harness"), { recursive: true });
    writeFileSync(
      join(dir, ".harness", "mcp.json"),
      JSON.stringify({
        servers: [
          {
            name: "filesystem",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
            env: { API_TOKEN: "secret-value" },
          },
        ],
      }),
    );
    const result = await listMcpServers(cfg(), false);
    expect(result.servers).toHaveLength(1);
    expect(result.servers[0]).toMatchObject({
      name: "filesystem",
      command: "npx",
      envKeys: ["API_TOKEN"],
      connected: null,
    });
    expect(JSON.stringify(result)).not.toContain("secret-value");
  });

  it("reports a config error for invalid mcp.json", async () => {
    mkdirSync(join(dir, ".harness"), { recursive: true });
    writeFileSync(join(dir, ".harness", "mcp.json"), "{not json");
    const result = await listMcpServers(cfg(), false);
    expect(result.servers).toEqual([]);
    expect(result.configError).toContain("解析失败");
  });
});

describe("listPlugins", () => {
  it("discovers workspace plugin.json manifests and ignores bare dirs", () => {
    const pluginDir = join(dir, ".harness", "plugins", "demo");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({ name: "demo", version: "1.2.0", description: "演示插件" }),
    );
    mkdirSync(join(dir, ".harness", "plugins", "not-a-plugin"), { recursive: true });

    const found = listPlugins(cfg()).filter((p) => p.source === "workspace");
    expect(found).toEqual([
      expect.objectContaining({
        name: "demo",
        version: "1.2.0",
        description: "演示插件",
        source: "workspace",
      }),
    ]);
  });

  it("parses a declared model provider and rejects invalid ones", () => {
    const good = join(dir, ".harness", "plugins", "prov");
    mkdirSync(good, { recursive: true });
    writeFileSync(
      join(good, "plugin.json"),
      JSON.stringify({
        name: "prov",
        provider: {
          id: "trae-ark",
          label: "Trae · 火山 Ark",
          baseURL: "https://ark.cn-beijing.volces.com/api/v3/",
          defaultModel: "doubao-seed-1-6",
          models: [{ id: "doubao-seed-1-6", hint: "Seed" }],
          auth: { file: "~/.trae-cn/trae-jwt-token", format: "raw" },
        },
      }),
    );
    const bad = join(dir, ".harness", "plugins", "badprov");
    mkdirSync(bad, { recursive: true });
    writeFileSync(
      join(bad, "plugin.json"),
      JSON.stringify({
        name: "badprov",
        provider: { id: "Bad ID!", baseURL: "not-a-url", defaultModel: "x" },
      }),
    );

    const found = listPlugins(cfg()).filter((p) => p.source === "workspace");
    const prov = found.find((p) => p.name === "prov");
    expect(prov?.provider).toMatchObject({
      id: "trae-ark",
      baseURL: "https://ark.cn-beijing.volces.com/api/v3",
      defaultModel: "doubao-seed-1-6",
      models: [{ id: "doubao-seed-1-6", hint: "Seed" }],
      auth: { file: "~/.trae-cn/trae-jwt-token", format: "raw" },
    });
    expect(found.find((p) => p.name === "badprov")?.provider).toBeUndefined();
  });

  it("surfaces a broken manifest instead of dropping it silently", () => {
    const pluginDir = join(dir, ".harness", "plugins", "broken");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), "{oops");

    const found = listPlugins(cfg()).filter((p) => p.path === pluginDir);
    expect(found).toHaveLength(1);
    expect(found[0].description).toContain("解析失败");
  });
});
