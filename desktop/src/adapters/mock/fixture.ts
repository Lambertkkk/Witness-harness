import type { HarnessEvent } from "../../types/harness";

/**
 * A hand-authored, replayable event script.
 *
 * Every event type in the contract appears here at least once so the mock demo
 * exercises the full UI surface. Nothing here is rendered directly — it goes
 * through the same reducer as real traffic.
 *
 * Content is deliberately dense: a first screen must show ≥25 distinguishable
 * information units, otherwise no amount of color work can look finished.
 */

const SESSION = "s-1a2b3c";
const NOW = Date.now();

/** Three files, each with ≥8 diff lines, for a credible Changes panel. */
function diffFiles() {
  return [
    {
      path: "src/auth/token-store.ts",
      status: "modified" as const,
      additions: 11,
      deletions: 5,
      patch: [
        "@@ -18,11 +18,17 @@ class TokenStore {",
        "   private refreshAt?: number;",
        "",
        "-  async store(tokens: TokenPair) {",
        "-    this.cache.set(tokens.accessToken);",
        "+  async store(tokens: TokenPair, ttlMs: number) {",
        "+    if (!tokens.refreshToken) {",
        "+      throw new AuthError('missing refresh token');",
        "+    }",
        "+    this.cache.set(tokens.accessToken, {",
        "+      refreshToken: tokens.refreshToken,",
        "+      expiresAt: Date.now() + ttlMs,",
        "+    });",
        "     this.refreshAt = Date.now() + ttlMs - SKEW_MS;",
        "     return tokens;",
        "   }",
      ].join("\n"),
    },
    {
      path: "src/auth/middleware.ts",
      status: "modified" as const,
      additions: 9,
      deletions: 4,
      patch: [
        "@@ -41,10 +41,15 @@ export async function authMiddleware(req: Request, next: Next) {",
        "   const header = req.headers.get('authorization');",
        "   if (!header) return unauthorized();",
        "",
        "-  const token = header.replace('Bearer ', '');",
        "-  if (!isValid(token)) return unauthorized();",
        "+  const token = header.slice('Bearer '.length);",
        "+  const record = await store.get(token);",
        "+  if (!record) return unauthorized();",
        "+",
        "+  if (record.expiresAt <= Date.now()) {",
        "+    await store.refresh(record.refreshToken);",
        "+  }",
        "",
        "   return next();",
        " }",
      ].join("\n"),
    },
    {
      path: "tests/upload.test.ts",
      status: "added" as const,
      additions: 10,
      deletions: 0,
      patch: [
        "@@ -0,0 +1,10 @@",
        "+import { describe, it, expect } from 'vitest';",
        "+import { uploadArtifact } from '../src/ci/upload';",
        "+",
        "+describe('uploadArtifact', () => {",
        "+  it('retries once on a 502 and then succeeds', async () => {",
        "+    const calls: number[] = [];",
        "+    const result = await uploadArtifact(fakeFile, {",
        "+      onAttempt: (n) => calls.push(n),",
        "+    });",
        "+    expect(calls).toEqual([1, 2]);",
        "+    expect(result.status).toBe('ok');",
      ].join("\n"),
    },
  ];
}

/** [delayMs, event] — delays are cumulative from the previous step. */
export const FIXTURE: Array<[number, HarnessEvent]> = [
  [
    120,
    {
      type: "session_created",
      sessionId: SESSION,
      title: "重构 auth-middleware 的 token 刷新",
      project: "witness-harness",
      cwd: "C:\\Users\\liangyuan\\code\\llm-harness",
      model: "deepseek-flash",
      at: NOW,
    },
  ],
  [80, { type: "status_change", sessionId: SESSION, status: "running", at: NOW + 80 }],

  // --- user turn -------------------------------------------------------
  [
    200,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-user-1",
      role: "user",
      channel: "text",
      delta:
        "auth-middleware 里 token 过期后没有自动刷新，导致用户每 15 分钟被踢一次。帮我加上刷新逻辑，并补一个回归测试。",
      at: NOW + 280,
    },
  ],

  // --- reasoning -------------------------------------------------------
  [
    260,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-r-1",
      role: "assistant",
      channel: "reasoning",
      delta: "先看 TokenStore 现在存了什么，再看 middleware 怎么取值。",
      at: NOW + 540,
    },
  ],
  [
    90,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-r-1",
      role: "assistant",
      channel: "reasoning",
      delta:
        " 如果 cache 只存 accessToken，刷新凭证就丢了，需要一起存进去并带上过期时间。",
      at: NOW + 630,
    },
  ],

  // --- tool: read file -------------------------------------------------
  [
    220,
    {
      type: "tool_call_start",
      sessionId: SESSION,
      callId: "call_read_1",
      name: "read_file",
      args: '{"path":"src/auth/token-store.ts"}',
      at: NOW + 850,
    },
  ],
  [
    380,
    {
      type: "tool_call_end",
      sessionId: SESSION,
      callId: "call_read_1",
      ok: true,
      summary: "96 lines",
      durationMs: 380,
      at: NOW + 1230,
    },
  ],
  [
    160,
    {
      type: "tool_call_start",
      sessionId: SESSION,
      callId: "call_read_2",
      name: "read_file",
      args: '{"path":"src/auth/middleware.ts"}',
      at: NOW + 1390,
    },
  ],
  [
    290,
    {
      type: "tool_call_end",
      sessionId: SESSION,
      callId: "call_read_2",
      ok: true,
      summary: "64 lines",
      durationMs: 290,
      at: NOW + 1680,
    },
  ],

  // --- assistant text --------------------------------------------------
  [
    240,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-a-1",
      role: "assistant",
      channel: "text",
      delta:
        "问题在 `TokenStore.store()`：它只把 accessToken 放进 cache，refreshToken 和过期时间都丢了。于是 middleware 判断不了「还能不能刷新」，只能一律拒绝。\n\n",
      at: NOW + 1920,
    },
  ],
  [
    140,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-a-1",
      role: "assistant",
      channel: "text",
      delta:
        "## 改动\n\n把两条凭证和过期时间一起存进去：\n\n```ts\nasync store(tokens: TokenPair, ttlMs: number) {\n  if (!tokens.refreshToken) {\n    throw new AuthError('missing refresh token');\n  }\n  this.cache.set(tokens.accessToken, {\n    refreshToken: tokens.refreshToken,\n    expiresAt: Date.now() + ttlMs,\n  });\n  this.refreshAt = Date.now() + ttlMs - SKEW_MS;\n  return tokens;\n}\n```\n\n",
      at: NOW + 2060,
    },
  ],
  [
    120,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-a-1",
      role: "assistant",
      channel: "text",
      delta:
        "middleware 侧改成先查记录、临近过期就刷新，刷新失败才返回 401。这样用户不会再被无预警踢下线。",
      at: NOW + 2180,
    },
  ],

  // --- tool: write files -----------------------------------------------
  [
    260,
    {
      type: "tool_call_start",
      sessionId: SESSION,
      callId: "call_write_1",
      name: "write_file",
      args: '{"path":"src/auth/token-store.ts"}',
      at: NOW + 2440,
    },
  ],
  [
    420,
    {
      type: "tool_call_end",
      sessionId: SESSION,
      callId: "call_write_1",
      ok: true,
      summary: "wrote 6 lines",
      durationMs: 420,
      at: NOW + 2860,
    },
  ],
  [
    180,
    {
      type: "tool_call_start",
      sessionId: SESSION,
      callId: "call_write_2",
      name: "write_file",
      args: '{"path":"tests/upload.test.ts"}',
      at: NOW + 3040,
    },
  ],
  [
    350,
    {
      type: "tool_call_end",
      sessionId: SESSION,
      callId: "call_write_2",
      ok: true,
      summary: "wrote 10 lines",
      durationMs: 350,
      at: NOW + 3390,
    },
  ],

  // --- diff arrives ----------------------------------------------------
  [160, { type: "diff_updated", sessionId: SESSION, files: diffFiles(), at: NOW + 3550 }],

  // --- terminal mirror -------------------------------------------------
  [
    200,
    { type: "terminal_created", terminalId: "term-1", at: NOW + 3750 },
  ],
  [
    120,
    { type: "terminal_output", terminalId: "term-1", data: "$ pnpm test\r\n", at: NOW + 3870 },
  ],
  [
    500,
    {
      type: "terminal_output",
      terminalId: "term-1",
      data:
        "\r\n RUN  v5.1.0 C:/repo/witness-harness\r\n\r\n ✓ tests/upload.test.ts (1 test) 42ms\r\n",
      at: NOW + 4370,
    },
  ],
  [
    240,
    {
      type: "terminal_output",
      terminalId: "term-1",
      data: " ✓ tests/auth.test.ts (12 tests) 128ms\r\n",
      at: NOW + 4610,
    },
  ],
  [
    300,
    {
      type: "terminal_output",
      terminalId: "term-1",
      // A real warning line, so the panel is not uniformly green.
      data:
        "\x1b[33mstderr | tests/auth.test.ts\r\nWarning: refresh window is 30s, narrower than the 60s clock skew\r\n\x1b[0m",
      at: NOW + 4910,
    },
  ],
  [
    200,
    {
      type: "terminal_output",
      terminalId: "term-1",
      data: "\r\n Test Files  2 passed (2)\r\n      Tests  13 passed (13)\r\n",
      at: NOW + 5110,
    },
  ],
  [
    160,
    {
      type: "terminal_output",
      terminalId: "term-1",
      data: "   Duration  1.24s\r\n\r\n$ \r\n",
      at: NOW + 5270,
    },
  ],

  // --- approval (dangerous command) ------------------------------------
  [
    260,
    {
      type: "tool_call_start",
      sessionId: SESSION,
      callId: "call_bash_1",
      name: "bash",
      args: '{"command":"rm -rf dist && pnpm build"}',
      at: NOW + 5530,
    },
  ],
  [
    180,
    {
      type: "approval_request",
      sessionId: SESSION,
      approvalId: "ap-1",
      callId: "call_bash_1",
      toolName: "bash",
      reason: "rm -rf dist && pnpm build",
      danger: true,
      at: NOW + 5710,
    },
  ],
];

/** Events emitted after the user approves `ap-1`. */
export const AFTER_APPROVAL: Array<[number, HarnessEvent]> = [
  [
    140,
    {
      type: "approval_resolved",
      sessionId: SESSION,
      approvalId: "ap-1",
      decision: "accept",
      at: Date.now(),
    },
  ],
  [
    1200,
    {
      type: "tool_call_end",
      sessionId: SESSION,
      callId: "call_bash_1",
      ok: true,
      summary: "dist/ rebuilt, 0 errors",
      durationMs: 1180,
      at: Date.now() + 1340,
    },
  ],
  [
    160,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-a-2",
      role: "assistant",
      channel: "text",
      delta: "构建通过，13 个测试全绿。刷新窗口那条 warning 建议一并收窄，要我改吗？",
      at: Date.now() + 1500,
    },
  ],
  [
    200,
    { type: "status_change", sessionId: SESSION, status: "completed", at: Date.now() + 1700 },
  ],
];

/** A failing run, used to demo the retryable error card. */
export const FAILURE_SCRIPT: Array<[number, HarnessEvent]> = [
  [
    120,
    {
      type: "message_delta",
      sessionId: SESSION,
      messageId: "m-user-2",
      role: "user",
      channel: "text",
      delta: "把 upload 测试也接进 CI 矩阵。",
      at: Date.now(),
    },
  ],
  [
    400,
    {
      type: "error",
      sessionId: SESSION,
      message: "402 Usage limit reached",
      advice: "当前 provider 额度用尽，切换到 deepseek 或稍后重试。",
      retryable: true,
      at: Date.now() + 520,
    },
  ],
  [
    100,
    { type: "status_change", sessionId: SESSION, status: "failed", at: Date.now() + 620 },
  ],
];

/**
 * Six sessions across two projects, covering all five visible statuses.
 * Created AFTER the primary session so the primary one owns `activeId`.
 */
export const SEED_SESSIONS: HarnessEvent[] = [
  {
    type: "session_created",
    sessionId: "s-prev-01",
    title: "修复 CI 里 flaky 的 upload 测试",
    project: "witness-harness",
    cwd: "C:\\Users\\liangyuan\\code\\llm-harness",
    model: "deepseek-flash",
    at: NOW - 1000 * 60 * 42,
  },
  {
    type: "session_created",
    sessionId: "s-prev-02",
    title: "给 terminal 面板加 PTY 后端",
    project: "witness-harness",
    cwd: "C:\\Users\\liangyuan\\code\\llm-harness",
    model: "deepseek-flash",
    at: NOW - 1000 * 60 * 60 * 3,
  },
  {
    type: "session_created",
    sessionId: "s-prev-03",
    title: "codex sidecar 协议调研",
    project: "witness-desktop",
    cwd: "C:\\Users\\liangyuan\\code\\witness-desktop",
    model: "deepseek-reasoner",
    at: NOW - 1000 * 60 * 60 * 5,
  },
  {
    type: "session_created",
    sessionId: "s-prev-04",
    title: "diff 双栏虚拟滚动",
    project: "witness-desktop",
    cwd: "C:\\Users\\liangyuan\\code\\witness-desktop",
    model: "deepseek-flash",
    at: NOW - 1000 * 60 * 60 * 26,
  },
  {
    type: "session_created",
    sessionId: "s-prev-05",
    title: "清理旧的 approval 缓存键",
    project: "witness-desktop",
    cwd: "C:\\Users\\liangyuan\\code\\witness-desktop",
    model: "deepseek-flash",
    at: NOW - 1000 * 60 * 60 * 72,
  },
];

/** Give the seeded sessions varied statuses so the filter chips have results. */
export const SEED_STATUSES: HarnessEvent[] = [
  { type: "status_change", sessionId: "s-prev-01", status: "awaiting_approval", at: NOW - 1000 * 30 },
  { type: "status_change", sessionId: "s-prev-02", status: "completed", at: NOW - 1000 * 60 * 3 },
  { type: "status_change", sessionId: "s-prev-03", status: "completed", at: NOW - 1000 * 60 * 60 * 5 },
  { type: "status_change", sessionId: "s-prev-04", status: "failed", at: NOW - 1000 * 60 * 60 * 26 },
  { type: "status_change", sessionId: "s-prev-05", status: "archived", at: NOW - 1000 * 60 * 60 * 72 },
];
