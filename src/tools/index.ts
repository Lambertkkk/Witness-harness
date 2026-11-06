import type { Config, ToolDef, StreamEvent } from '../core/types.js';
import { buildFilesystemTools } from './filesystem.js';
import { buildBashTool } from './bash.js';
import { buildTodoTool } from './todo.js';
import { buildWebTools } from './web.js';

export type ToolBuildOptions = {
  onTodos?: (todos: { content: string; status: string }[]) => void;
};

/** The 10 hardcoded tools (ADR 0002 / D9). No registry, no plugins. */
export function buildTools(cfg: Config, opts: ToolBuildOptions = {}): ToolDef[] {
  return [
    ...buildFilesystemTools(cfg),   // 1-6
    buildBashTool(cfg),             // 7
    buildTodoTool(opts.onTodos),    // 8
    ...buildWebTools(cfg),          // 9-10
  ];
}

export function toolSummary(name: string, result: { content: string; isError?: boolean }, cfg: Config): string {
  const oneLine = result.content.replace(/\s+/g, ' ').trim();
  const max = 120;
  const short = oneLine.length > max ? oneLine.slice(0, max) + '…' : oneLine;
  return `${result.isError ? '✗' : '✓'} ${name}: ${short}`;
}

export type { StreamEvent };
