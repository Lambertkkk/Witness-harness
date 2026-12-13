import type { Config, ToolDef, StreamEvent } from "../core/types.js";
import { buildFilesystemTools } from "./filesystem.js";
import { buildBashTool } from "./bash.js";
import { buildRunScriptTool } from "./runscript.js";
import { buildTodoTool } from "./todo.js";
import { buildWebTools } from "./web.js";
import { buildBrowserTools, type BrowserControlFn } from "./browser.js";
import { buildComputerTools } from "./computer.js";

export type ToolBuildOptions = {
  onTodos?: (todos: { content: string; status: string }[]) => void;
  /** Desktop embedded-browser channel; absent outside the desktop app. */
  browserControl?: BrowserControlFn;
  /** Register computer-use tools (Windows desktop sessions only — the
   *  CLI/TUI toolset stays free of screen/mouse surface by default). */
  computer?: boolean;
};

/** Hardcoded tools (ADR 0002 / D9). No registry, no plugins.
 * LongCat has no Search/Fetch endpoints. */
export function buildTools(
  cfg: Config,
  opts: ToolBuildOptions = {},
): ToolDef[] {
  return [
    ...buildFilesystemTools(cfg), // 1-6
    buildBashTool(cfg), // 7
    buildRunScriptTool(cfg), // P1 PTC
    buildTodoTool(opts.onTodos),
    // Embedded-browser control (desktop only; see tools/browser.ts).
    ...(opts.browserControl
      ? buildBrowserTools(opts.browserControl, {
          workspaceRoot: cfg.workspaceRoot,
          extraReadRoots: cfg.extraReadRoots,
        })
      : []),
    // Computer use (Windows desktop sessions opt in explicitly).
    ...(opts.computer ? buildComputerTools(cfg) : []),
    // ADR 0016: client-side web tools are registered when the mode is "tools",
    // OR when it is "builtin" but thinking is OFF (server web tools require
    // thinking mode, so we fall back to the client tools instead of leaving the
    // model with no web capability at all).
    ...(cfg.supportsWebTools &&
    (cfg.webMode === "tools" || (cfg.webMode === "builtin" && !cfg.thinking))
      ? buildWebTools(cfg)
      : []),
  ];
}

/**
 * ADR 0015 — read-only toolset for the explore sub-agent.
 *
 * Deliberately EXCLUDES every write/execute surface: no write_file, no
 * edit_file, no run_script, no todo_write. `bash` is kept but wrapped in a
 * read-only allowlist so git log/diff and similar inspection still work while
 * `rm`, `git push`, installs and redirection are refused.
 *
 * Being physically incapable of mutation is what lets the sub-agent run without
 * approval prompts and explore aggressively without endangering the workspace.
 */
export function buildExploreTools(cfg: Config): ToolDef[] {
  const fs = buildFilesystemTools(cfg).filter((t) => t.category === "read");
  return [...fs, buildBashTool(cfg, { readOnly: true })];
}

export function toolSummary(
  name: string,
  result: { content: string; isError?: boolean },
  cfg: Config,
): string {
  const oneLine = result.content.replace(/\s+/g, " ").trim();
  const max = 120;
  const short = oneLine.length > max ? oneLine.slice(0, max) + "…" : oneLine;
  return `${result.isError ? "x" : "+"} ${name}: ${short}`;
}

export type { StreamEvent };
