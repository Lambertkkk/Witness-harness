import { defineConfig } from "vitest/config";

// Desktop tests live under src/. The build/ and release/ trees hold the
// staged server (incl. node-pty's own test files under external/), which
// must never be collected as this package's suites.
export default defineConfig({
  test: {
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/release/**",
      "**/.git/**",
    ],
  },
});
