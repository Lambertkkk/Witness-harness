import { resolve, join } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import type { Config, PermissionMode } from './types.js';

const MODE_VALUES: PermissionMode[] = ['read-only', 'workspace-write', 'danger-full-access'];

function parseMode(v: string | undefined, fallback: PermissionMode): PermissionMode {
  if (!v) return fallback;
  return (MODE_VALUES as string[]).includes(v) ? (v as PermissionMode) : fallback;
}

function num(v: string | undefined, fallback: number): number {
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Build config from process.env + .env in cwd. Values from the real environment
 * win over the .env file. No behaviour decisions are made here — every knob is
 * traceable to an ADR or to an env var the user can override.
 */
export function loadConfig(overrides: Partial<Config> = {}): Config {
  loadDotenv({ quiet: true });

  const cwd = overrides.cwd ?? process.cwd();
  const workspaceRoot = resolve(overrides.workspaceRoot ?? process.env.HARNESS_WORKSPACE ?? cwd);

  const apiKey = overrides.apiKey ?? process.env.DEEPSEEK_API_KEY ?? '';

  return {
    apiKey,
    baseURL: overrides.baseURL ?? process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
    model: overrides.model ?? process.env.DEEPSEEK_MODEL ?? 'deepseek-flash',
    // DSH defaultContextWindow is 1_000_000 (dsh-sdk-minimal/cordis.patch.yml L30).
    contextWindow: num(overrides.contextWindow?.toString() ?? process.env.DEEPSEEK_CONTEXT_WINDOW, 1_000_000),
    permissionMode: parseMode(
      overrides.permissionMode ?? process.env.HARNESS_PERMISSION_MODE,
      'workspace-write',
    ),
    workspaceRoot,
    cwd,
    thinking: overrides.thinking ?? (process.env.HARNESS_THINKING ?? 'on') !== 'off',
    reasoningEffort: (overrides.reasoningEffort ?? process.env.HARNESS_REASONING_EFFORT ?? 'high') as Config['reasoningEffort'],
    // Dynamic threshold bound to the model's context limit, never a hardcoded 92%.
    compactThreshold: num(overrides.compactThreshold?.toString() ?? process.env.HARNESS_COMPACT_THRESHOLD, 0.8),
    toolResultMaxChars: num(overrides.toolResultMaxChars?.toString() ?? process.env.HARNESS_TOOL_RESULT_MAX, 100_000),
    bashMaxChars: num(overrides.bashMaxChars?.toString() ?? process.env.HARNESS_BASH_MAX, 30_000),
    searchMaxResults: num(overrides.searchMaxResults?.toString() ?? process.env.HARNESS_SEARCH_MAX, 100),
    maxParallelToolCalls: num(overrides.maxParallelToolCalls?.toString() ?? process.env.HARNESS_MAX_PARALLEL, 10),
    toolTimeoutMs: num(overrides.toolTimeoutMs?.toString() ?? process.env.HARNESS_TOOL_TIMEOUT_MS, 300_000),
    loopWindow: num(overrides.loopWindow?.toString() ?? process.env.HARNESS_LOOP_WINDOW, 10),
    loopMaxRepeats: num(overrides.loopMaxRepeats?.toString() ?? process.env.HARNESS_LOOP_MAX_REPEATS, 5),
    sessionsDir: overrides.sessionsDir ?? process.env.HARNESS_SESSIONS_DIR ?? join(cwd, '.harness', 'sessions'),
    instructionFiles: overrides.instructionFiles ?? ['AGENTS.md', 'HARNESS.md'],
    instructionMaxBytes: num(overrides.instructionMaxBytes?.toString() ?? process.env.HARNESS_INSTRUCTIONS_MAX, 65_536),
    foldReasoning: overrides.foldReasoning ?? (process.env.HARNESS_FOLD_REASONING ?? 'on') !== 'off',
  };
}

export function requireApiKey(cfg: Config): void {
  if (!cfg.apiKey) {
    throw new Error(
      '缺少 DEEPSEEK_API_KEY。请在项目根目录创建 .env（参见 .env.example）并填入：\n' +
        '  DEEPSEEK_API_KEY=sk-...\n' +
        '获取地址：https://platform.deepseek.com/api_keys',
    );
  }
}
