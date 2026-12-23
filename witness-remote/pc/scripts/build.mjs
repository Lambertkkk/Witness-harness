import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const out = resolve(root, "dist");
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [resolve(root, "src/bridge.cjs")],
  outfile: resolve(out, "remote-bridge.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  charset: "utf8",
});

await build({
  entryPoints: [resolve(root, "src/cli.cjs")],
  outfile: resolve(out, "witness-remote.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  charset: "utf8",
});

console.log("built bridge + cli");
