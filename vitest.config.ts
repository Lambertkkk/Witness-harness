import { defineConfig } from "vitest/config";

// The desktop/ tree is a synced mirror of the desktop app (its own
// vitest suite lives there and resolves react etc. from its own
// node_modules). Without this exclude, the server suite collects
// desktop tests too and fails resolving browser-side packages.
export default defineConfig({
  test: {
    exclude: ["**/node_modules/**", "**/desktop/**", "**/witness-remote/**", "**/build/**", "**/dist/**", "**/release/**"],
  },
});
