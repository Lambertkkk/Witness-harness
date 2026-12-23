import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

/**
 * Production CSP tightening: index.html carries a dev-friendly policy
 * (HMR websocket + React-refresh eval). At build time (no dev server)
 * swap in a strict policy — no unsafe-inline/unsafe-eval scripts, no
 * websocket connect-src — so the packaged renderer can't execute
 * injected inline code even if markup injection ever occurs.
 */
const prodCsp = {
  name: "witness-prod-csp",
  transformIndexHtml(html: string, ctx: { server?: unknown }) {
    if (ctx.server) return html;
    const strict =
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; ` +
      `script-src 'self'; style-src 'self' 'unsafe-inline'; ` +
      `img-src 'self' data: blob:; font-src 'self' data:; ` +
      `connect-src 'self'; object-src 'none'; base-uri 'self'; ` +
      `frame-src 'none'; form-action 'self'" />`;
    return html.replace(
      /<meta\s+http-equiv="Content-Security-Policy"[^>]*\/?>/,
      strict,
    );
  },
};

export default defineConfig({
  // Relative asset paths are mandatory for the packaged app: Electron
  // loadFile()s dist/index.html, where the default "/" base would resolve
  // /assets/* against the filesystem root and black-screen the window.
  base: "./",
  plugins: [react(), tailwind(), prodCsp],
  server: { port: 5173, strictPort: true },
  build: {
    target: "chrome120",
    rollupOptions: {
      output: {
        // Split the heavy vendors (xterm was already lazy-imported;
        // React/Radix/markdown tooling dominated the one 900kB blob)
        // so the entry chunk stays small and caches independently.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("@xterm")) return "terminal";
          if (id.includes("react") || id.includes("scheduler")) return "react";
          return "vendor";
        },
      },
    },
  },
});
