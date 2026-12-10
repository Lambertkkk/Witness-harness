import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listMcpServers,
  listPlugins,
  setPluginEnabled,
} from "../src/server/extensions.js";
import type { Config } from "../src/core/types.js";

let dir = "";
const cfg = () => ({ workspaceRoot: dir }) as unknown as Config;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "witness-extensions-"));
  // Isolate from the repo's real bundled plugins dir + state file.
  process.env.WITNESS_BUNDLED_PLUGINS_DIR = join(dir, "no-bundled-plugins");
  process.env.WITNESS_PLUGINS_STATE_FILE = join(dir, "plugins-state.json");
});

afterEach(() => {
  delete process.env.WITNESS_BUNDLED_PLUGINS_DIR;
  delete process.env.WITNESS_PLUGINS_STATE_FILE;
  rmSync(dir, { recursive: true, force: true });
});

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

  it("discovers bundled plugin MCP servers; workspace entries win on name conflict", async () => {
    const bundled = join(dir, "bundled-root");
    const pluginDir = join(bundled, "opencode");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "opencode-mcp.mjs"), "// fake plugin server\n");
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        name: "opencode",
        version: "0.1.0",
        mcp: { serverName: "opencode", script: "opencode-mcp.mjs" },
      }),
    );
    process.env.WITNESS_BUNDLED_PLUGINS_DIR = bundled;

    const result = await listMcpServers(cfg(), false);
    const found = result.servers.find((s) => s.name === "opencode");
    expect(found?.source).toBe("bundled");
    expect(found?.command).toBe("node");
    expect(found?.args[0]).toContain("opencode-mcp.mjs");

    // Workspace declaration of the same name shadows the bundled row.
    mkdirSync(join(dir, ".harness"), { recursive: true });
    writeFileSync(
      join(dir, ".harness", "mcp.json"),
      JSON.stringify({ servers: [{ name: "opencode", command: "node", args: ["mine.mjs"] }] }),
    );
    const shadowed = await listMcpServers(cfg(), false);
    expect(shadowed.servers.filter((s) => s.name === "opencode")).toHaveLength(1);
    expect(shadowed.servers[0]?.source).toBe("workspace");
  });

  it("reports a config error for invalid mcp.json", async () => {
    mkdirSync(join(dir, ".harness"), { recursive: true });
    writeFileSync(join(dir, ".harness", "mcp.json"), "{not json");
    const result = await listMcpServers(cfg(), false);
    expect(result.servers).toEqual([]);
    expect(result.configError).toContain("解析失败");
  });
});

describe("plugin enable/disable", () => {
  it("persists disabled state, marks summaries, and hides the bundled MCP entry", async () => {
    const bundled = join(dir, "bundled-root");
    const pluginDir = join(bundled, "opencode");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "opencode-mcp.mjs"), "// fake\n");
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        name: "opencode",
        version: "0.1.0",
        mcp: { serverName: "opencode", script: "opencode-mcp.mjs" },
      }),
    );
    process.env.WITNESS_BUNDLED_PLUGINS_DIR = bundled;

    expect(
      (await listMcpServers(cfg(), false)).servers.some((s) => s.name === "opencode"),
    ).toBe(true);

    setPluginEnabled("opencode", false);
    expect(
      (await listMcpServers(cfg(), false)).servers.some((s) => s.name === "opencode"),
    ).toBe(false);
    // The repo's real bundled opencode plugin (llm-harness/plugins) is
    // the one listPlugins sees; the toggle marks it disabled there too.
    expect(listPlugins(cfg()).find((p) => p.name === "opencode")?.enabled).toBe(false);

    setPluginEnabled("opencode", true);
    expect(listPlugins(cfg()).find((p) => p.name === "opencode")?.enabled).toBe(true);
    expect(
      (await listMcpServers(cfg(), false)).servers.some((s) => s.name === "opencode"),
    ).toBe(true);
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
