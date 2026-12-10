import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Several suites shell out to `git` (shadow checkpoints for /undo) and
    // spawn CLI subprocesses. Running them fully parallel makes git contend on
    // the same index/lock on Windows and produces flaky failures that pass
    // individually. Cap the concurrency so the suite is deterministic.
    maxConcurrency: 1,
    fileParallelism: false,
    testTimeout: 40_000,
    hookTimeout: 40_000,
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      // Vendored desktop suites that need the desktop package's own
      // node_modules (react) — covered by witness-desktop's pnpm verify.
      "desktop/src/adapters/real/RealAdapter.test.ts",
    ],
  },
});
