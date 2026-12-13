// electron-builder afterPack hook: verify the staged server survived
// packaging intact. electron-builder silently drops `node_modules`
// directories from extraResources, which is why node-pty ships under
// `external/` — if a future staging change regresses that, the packaged
// app would otherwise only fail later with "Cannot find module
// 'node-pty'" when the user opens a terminal. Fail the build instead.
const { existsSync, readdirSync } = require("node:fs");
const path = require("node:path");

function hasNativeBinary(pkgDir) {
  const releaseDir = path.join(pkgDir, "build", "Release");
  try {
    if (readdirSync(releaseDir).some((f) => f.endsWith(".node"))) return true;
  } catch {
    /* no build/Release — fall through to prebuilds */
  }
  const prebuildsDir = path.join(pkgDir, "prebuilds");
  try {
    return readdirSync(prebuildsDir).length > 0;
  } catch {
    return false;
  }
}

module.exports = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  if (!appOutDir) return;
  const candidates = [
    path.join(appOutDir, "resources", "server"),
    path.join(appOutDir, "Contents", "Resources", "server"),
  ];
  const serverDir = candidates.find((p) => existsSync(path.join(p, "dist", "server", "cli.js")));
  if (!serverDir) {
    // On win32 the layout is known: a missing staged server is a
    // broken pack, not "nothing to verify" (the old silent return
    // let exactly that ship).
    if (context.electronPlatformName === "win32") {
      throw new Error(
        `[after-pack] staged server not found in pack output (${candidates.join(", ")}) — ` +
          `check scripts/stage-server.mjs staging destination`,
      );
    }
    return; // different layout/platform — nothing to verify
  }
  const ptyPkg = path.join(serverDir, "external", "node-pty");
  if (!existsSync(path.join(ptyPkg, "package.json")) || !hasNativeBinary(ptyPkg)) {
    throw new Error(
      `[after-pack] packaged server is missing external/node-pty (package.json/native binary) ` +
        `under ${serverDir} — electron-builder dropped it again; ` +
        `check scripts/stage-server.mjs staging destination`,
    );
  }
  console.log(`[after-pack] bundled server OK (node-pty at ${ptyPkg})`);
  // Voice runtime: sherpa-onnx native addon must survive packaging
  // alongside its platform package (sibling layout is load-bearing).
  const resourcesDir = path.join(appOutDir, "resources");
  const sherpaNode = path.join(
    resourcesDir,
    "sherpa",
    "sherpa-onnx-win-x64",
    "sherpa-onnx.node",
  );
  const sherpaWrapper = path.join(
    resourcesDir,
    "sherpa",
    "sherpa-onnx-node",
    "package.json",
  );
  if (!existsSync(sherpaNode) || !existsSync(sherpaWrapper)) {
    throw new Error(
      `[after-pack] packaged app is missing the sherpa voice runtime ` +
        `(sherpa-onnx.node / sherpa-onnx-node/package.json) under ${path.join(resourcesDir, "sherpa")} — ` +
        `check scripts/stage-server.mjs staging`,
    );
  }
  console.log(`[after-pack] sherpa voice runtime OK`);
};
