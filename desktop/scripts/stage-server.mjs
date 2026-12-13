// Stages the llm-harness server into build/server/ so electron-builder can
// ship it as an extraResource (process.resourcesPath/server). Same two
// layouts as electron/main.cjs: desktop as a sibling of llm-harness, or
// vendored inside the repo as desktop/ (repo root is the harness).
//
// Primary path: bundle the server's TypeScript entry (src/server/cli.ts)
// into a single ESM file with esbuild. All JS dependencies (dotenv, openai,
// commander, zod, ...) are inlined, so the packaged server does not depend
// on copying pnpm's symlink/junction layout (which silently produced empty
// package dirs on Windows). node-pty is native and stays external: its real
// directory is copied to external/node-pty next to the bundle — NOT under a
// literal node_modules/ name, because electron-builder silently drops
// node_modules directories from extraResources (verified in the installed
// app: resources/server had no node_modules at all, and the terminal died
// with "Cannot find module 'node-pty'").
//
// Fallback (esbuild unavailable): copy the harness's built dist/ plus its
// production node_modules (realpath-resolved, .pnpm store included minus
// dev packages). The fallback needs `pnpm run build` in llm-harness first.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");

const candidates = [
  resolve(desktopRoot, "..", "llm-harness"), // sibling layout
  resolve(desktopRoot, ".."), // vendored desktop/ inside the harness repo
];
const harnessDir = candidates.find(
  (c) =>
    existsSync(join(c, "src", "server", "cli.ts")) ||
    existsSync(join(c, "dist", "server", "cli.js")),
);

if (!harnessDir) {
  console.error(
    "[stage-server] harness server entry not found\n" +
      `  (looked in: ${candidates.join(", ")})`,
  );
  process.exit(1);
}
console.log(`[stage-server] harness: ${harnessDir}`);

const dest = join(desktopRoot, "build", "server");
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });

const copyEntry = (src, dst) => {
  cpSync(realpathSync(src), dst, { recursive: true, dereference: true });
};

/**
 * Copy the native node-pty package (real dir) to external/node-pty next to
 * the bundle/dist and VERIFY the copy: package.json + a native .node binary
 * must be present. A silent miss here surfaces only at runtime in the
 * packaged app ("Cannot find module 'node-pty'"), so packaging fails fast
 * instead. The external/ name (not node_modules/) is load-bearing — see
 * the header comment about electron-builder's default exclusions.
 */
function stageNodePty() {
  const candidates = [
    join(harnessDir, "node_modules", "node-pty"),
  ];
  // pnpm store fallback: .pnpm/node-pty@<ver>/node_modules/node-pty
  try {
    const store = join(harnessDir, "node_modules", ".pnpm");
    for (const entry of readdirSync(store)) {
      if (entry.startsWith("node-pty@")) {
        candidates.push(join(store, entry, "node_modules", "node-pty"));
      }
    }
  } catch {
    /* no store — top-level candidate only */
  }
  const src = candidates.find((c) => existsSync(join(c, "package.json")));
  if (!src) {
    console.error(
      "[stage-server] node-pty package.json not found (looked in: " +
        candidates.join(", ") +
        ") — run `pnpm install` in llm-harness",
    );
    process.exit(1);
  }
  mkdirSync(join(dest, "external"), { recursive: true });
  const dst = join(dest, "external", "node-pty");
  // Runtime files only: package.json + lib/ (minus its own tests) +
  // prebuilds/ + build/Release. Shipping src/*.test.ts would let the
  // desktop's vitest collect node-pty's suites from build/ and break
  // `pnpm verify`, and they are dead weight in the installer anyway.
  mkdirSync(dst, { recursive: true });
  cpSync(join(src, "package.json"), join(dst, "package.json"));
  if (existsSync(join(src, "lib"))) {
    cpSync(join(src, "lib"), join(dst, "lib"), {
      recursive: true,
      dereference: true,
      filter: (p) => !/\.test\.(js|ts)$/.test(p),
    });
  }
  // Only the win32-x64 prebuild ships (target platform/arch), and
  // never *.pdb/*.map debug symbols (≈53MB of the old 59MB payload).
  if (existsSync(join(src, "prebuilds"))) {
    cpSync(join(src, "prebuilds"), join(dst, "prebuilds"), {
      recursive: true,
      dereference: true,
      filter: (p) => {
        if (/\.(pdb|map)$/i.test(p)) return false;
        const segments = p.split(/[\\/]/);
        const inPrebuilds = segments.includes("prebuilds");
        const platformDirs = segments.filter((s) =>
          /^(win32|darwin|linux)-(x64|arm64|ia32)$/.test(s),
        );
        return !inPrebuilds || platformDirs.length === 0 || platformDirs.includes("win32-x64");
      },
    });
  }
  if (existsSync(join(src, "build", "Release"))) {
    mkdirSync(join(dst, "build"), { recursive: true });
    cpSync(join(src, "build", "Release"), join(dst, "build", "Release"), {
      recursive: true,
      dereference: true,
      filter: (p) => !/\.(pdb|map)$/i.test(p),
    });
  }
  const nativeBins = [
    join(dst, "build", "Release", "pty.node"),
    join(dst, "prebuilds"),
  ];
  const nativeOk =
    existsSync(join(dst, "package.json")) &&
    nativeBins.some((p) => existsSync(p));
  if (!nativeOk) {
    console.error(
      `[stage-server] node-pty copy incomplete at ${dst} (package.json/native binary missing) — ` +
        "check harness node_modules/node-pty contents",
    );
    process.exit(1);
  }
  console.log(`[stage-server] node-pty staged from ${realpathSync(src)}`);
}

async function bundleWithEsbuild() {
  const require = createRequire(join(desktopRoot, "package.json"));
  let esbuild;
  try {
    esbuild = require("esbuild");
  } catch {
    return false;
  }
  const entry = join(harnessDir, "src", "server", "cli.ts");
  if (!existsSync(entry)) return false;
  await esbuild.build({
    entryPoints: [entry],
    outfile: join(dest, "dist", "server", "cli.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["node-pty"],
    logLevel: "info",
    // CJS deps inlined by esbuild (dotenv, openai, ...) call require() at
    // runtime; without a real `require` in scope esbuild's shim throws
    // "Dynamic require of \"fs\" is not supported" and the server dies on
    // startup. The standard banner supplies require/__dirname/__filename.
    banner: {
      // Aliased imports: the bundle's own code imports the same names
      // (fileURLToPath etc.), and a duplicate top-level declaration is a
      // SyntaxError before anything runs.
      js: [
        "import { createRequire as __witnessCreateRequire } from 'node:module';",
        "import { fileURLToPath as __witnessFileURLToPath } from 'node:url';",
        "const require = __witnessCreateRequire(import.meta.url);",
        "const __dirname = __witnessFileURLToPath(new URL('.', import.meta.url));",
        "const __filename = __witnessFileURLToPath(import.meta.url);",
      ].join("\n"),
    },
  });
  cpSync(join(harnessDir, "package.json"), join(dest, "package.json"));
  stageNodePty();
  console.log("[stage-server] bundled server with esbuild (node-pty external)");
  return true;
}

function copyBuiltDist() {
  const distSrc = join(harnessDir, "dist");
  if (!existsSync(join(distSrc, "server", "cli.js"))) {
    console.error(
      "[stage-server] esbuild unavailable and harness not built.\n" +
        "  Run `pnpm install` (adds esbuild) or `pnpm run build` in llm-harness first.",
    );
    process.exit(1);
  }
  cpSync(distSrc, join(dest, "dist"), { recursive: true, dereference: true });
  cpSync(join(harnessDir, "package.json"), join(dest, "package.json"));

  const modulesSrc = join(harnessDir, "node_modules");
  // NOT build/server/node_modules: electron-builder silently drops
  // node_modules dirs from extraResources, which produced a pack
  // that passed afterPack yet crashed on launch (Cannot find
  // module). Stage under external/node_modules instead — the
  // server is launched with NODE_PATH=<server>/external, so bare
  // imports resolve from there (same trick as node-pty).
  const modulesDest = join(dest, "external", "node_modules");
  if (!existsSync(modulesSrc)) {
    console.error("[stage-server] node_modules missing — run `pnpm install` in llm-harness");
    process.exit(1);
  }
  const EXCLUDE = new Set([".bin", ".pnpm", ".modules.yaml", "vitest", "tsx", "typescript", "prettier"]);
  mkdirSync(modulesDest, { recursive: true });
  for (const entry of readdirSync(modulesSrc)) {
    if (entry.startsWith(".") || EXCLUDE.has(entry)) continue;
    copyEntry(join(modulesSrc, entry), join(modulesDest, entry));
  }
  const storeSrc = join(modulesSrc, ".pnpm");
  const DEV_STORE_RE = /^(vitest|tsx|typescript|prettier)@|^@types\+/;
  if (existsSync(storeSrc)) {
    const storeDest = join(modulesDest, ".pnpm");
    mkdirSync(storeDest, { recursive: true });
    for (const entry of readdirSync(storeSrc)) {
      if (DEV_STORE_RE.test(entry)) continue;
      copyEntry(join(storeSrc, entry), join(storeDest, entry));
    }
  }
  // Native PTY must also land in external/ (builder drops node_modules);
  // the server's loader falls back to ../../external/node-pty.
  stageNodePty();
  console.log("[stage-server] copied built dist + production node_modules (fallback)");
}

if (!(await bundleWithEsbuild())) {
  copyBuiltDist();
}

// Plugins (trae/workbuddy/opencode/ppt-master) are deliberately NOT
// shipped in the installer: they load from the user's local plugin
// dirs (~/.witness/plugins, ~/.witness-harness/skills) at runtime.
// This also keeps ~13k skill-template files out of the NSIS payload,
// which was the slow part of every pack.

/**
 * sherpa-onnx runtime (voice dictation, SenseVoice): stage the
 * JS wrapper + win-x64 native package as sibling dirs under
 * build/sherpa/ (shipped as extraResources to resources/sherpa).
 * The wrapper's addon loader resolves ../sherpa-onnx-win-x64
 * relative to itself, so the sibling layout is load-bearing.
 * Mandatory: voice has no fallback engine anymore, so a missing
 * runtime fails the pack instead of shipping a dead mic button.
 */
async function ensureSherpaRuntime() {
  const sherpaDest = join(desktopRoot, "build", "sherpa");
  rmSync(sherpaDest, { recursive: true, force: true });
  mkdirSync(sherpaDest, { recursive: true });
  const fail = (msg) => {
    console.error(`[stage-server] ${msg}`);
    process.exit(1);
  };
  const nodePkg = join(desktopRoot, "node_modules", "sherpa-onnx-node");
  if (!existsSync(join(nodePkg, "package.json"))) {
    fail("sherpa-onnx-node not installed — run `pnpm install` in desktop (voice engine is mandatory now)");
  }
  // pnpm keeps the platform package in the store, not top-level
  // node_modules (same layout trap as node-pty): search both.
  const platCandidates = [join(desktopRoot, "node_modules", "sherpa-onnx-win-x64")];
  try {
    const store = join(desktopRoot, "node_modules", ".pnpm");
    for (const entry of readdirSync(store)) {
      if (entry.startsWith("sherpa-onnx-win-x64@")) {
        platCandidates.push(join(store, entry, "node_modules", "sherpa-onnx-win-x64"));
      }
    }
  } catch {
    /* no store — top-level candidate only */
  }
  const platPkg = platCandidates.find((c) => existsSync(join(c, "sherpa-onnx.node")));
  if (!platPkg) {
    fail("sherpa-onnx-win-x64 native addon missing — run `pnpm install` in desktop");
  }
  cpSync(realpathSync(nodePkg), join(sherpaDest, "sherpa-onnx-node"), {
    recursive: true,
    dereference: true,
  });
  cpSync(realpathSync(platPkg), join(sherpaDest, "sherpa-onnx-win-x64"), {
    recursive: true,
    dereference: true,
  });
  const stagedNode = join(sherpaDest, "sherpa-onnx-win-x64", "sherpa-onnx.node");
  if (!existsSync(stagedNode)) {
    fail(`sherpa native addon copy incomplete at ${sherpaDest}`);
  }
  console.log("[stage-server] sherpa-onnx runtime staged");
}

await ensureSherpaRuntime();


// Fail packaging (not the packaged app) when the staged server is incomplete.
const required = [
  join(dest, "dist", "server", "cli.js"),
  join(dest, "external", "node-pty", "package.json"),
];
const missing = required.filter((p) => !existsSync(p));
if (missing.length) {
  console.error(`[stage-server] staged server incomplete, missing:\n  ${missing.join("\n  ")}`);
  process.exit(1);
}

console.log(`[stage-server] staged server at ${dest}`);
