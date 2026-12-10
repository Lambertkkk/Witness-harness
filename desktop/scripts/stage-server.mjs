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
  if (existsSync(join(src, "prebuilds"))) {
    cpSync(join(src, "prebuilds"), join(dst, "prebuilds"), {
      recursive: true,
      dereference: true,
    });
  }
  if (existsSync(join(src, "build", "Release"))) {
    mkdirSync(join(dst, "build"), { recursive: true });
    cpSync(join(src, "build", "Release"), join(dst, "build", "Release"), {
      recursive: true,
      dereference: true,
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
  const modulesDest = join(dest, "node_modules");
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

// Ship the bundled provider plugins (trae/workbuddy manifests) inside the
// server resources so they're discoverable without manual installation.
const pluginsSrc = join(desktopRoot, "plugins");
if (existsSync(pluginsSrc)) {
  cpSync(pluginsSrc, join(dest, "plugins"), { recursive: true, dereference: true });
  console.log("[stage-server] bundled plugins copied");
}

/**
 * whisper.cpp runtime (voice dictation): download the pinned Windows
 * x64 CPU build once into build/whisper-cache, stage whisper-cli.exe
 * + DLLs into build/whisper/ (shipped as extraResources). Failure is
 * a warning, not a pack failure — voice input then asks for a custom
 * binary path in Settings.
 */
async function ensureWhisperRuntime() {
  const whisperDest = join(desktopRoot, "build", "whisper");
  const cli = join(whisperDest, "whisper-cli.exe");
  if (existsSync(cli)) {
    console.log("[stage-server] whisper runtime cached");
    return;
  }
  try {
    mkdirSync(whisperDest, { recursive: true });
    const cacheDir = join(desktopRoot, "build", "whisper-cache");
    mkdirSync(cacheDir, { recursive: true });
    const zipPath = join(cacheDir, "whisper-bin-x64.zip");
    const zipUrl =
      "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
    if (!existsSync(zipPath)) {
      console.log("[stage-server] downloading whisper.cpp runtime (win x64)…");
      const res = await fetch(zipUrl, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
    }
    const extracted = join(cacheDir, "extracted");
    rmSync(extracted, { recursive: true, force: true });
    mkdirSync(extracted, { recursive: true });
    // Prefer bsdtar (ships with Windows 10+): Expand-Archive under the
    // PowerShell 7.7 that PATH resolves first fails intermittently
    // (ExtractToDirectory overload), while tar.exe is deterministic.
    let ps = spawnSync("tar.exe", ["-xf", zipPath, "-C", extracted], { encoding: "utf8" });
    if (ps.status !== 0 || !existsSync(join(extracted, "Release"))) {
      ps = spawnSync(
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Expand-Archive -Force -LiteralPath '${zipPath}' -DestinationPath '${extracted}'`,
        ],
        { encoding: "utf8" },
      );
      if (ps.status !== 0) {
        throw new Error(`zip extract failed: ${String(ps.stderr || ps.stdout || "").trim().slice(0, 200)}`);
      }
    }
    const releaseDir = join(extracted, "Release");
    for (const f of readdirSync(releaseDir)) {
      if (f === "whisper-cli.exe" || f.endsWith(".dll")) {
        cpSync(join(releaseDir, f), join(whisperDest, f));
      }
    }
    if (!existsSync(cli)) throw new Error("whisper-cli.exe missing after extract");
    console.log("[stage-server] whisper runtime staged");
  } catch (e) {
    console.warn(
      `[stage-server] WARNING whisper runtime unavailable: ${e instanceof Error ? e.message : String(e)} — voice input will prompt for a custom path`,
    );
    mkdirSync(whisperDest, { recursive: true });
    writeFileSync(
      join(whisperDest, "README.txt"),
      "whisper.cpp runtime unavailable at pack time; voice input needs a custom whisper-cli path in Settings.\n",
    );
  }
}

await ensureWhisperRuntime();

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
