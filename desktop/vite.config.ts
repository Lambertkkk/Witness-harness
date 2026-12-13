import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

export default defineConfig({
  // Relative asset paths are mandatory for the packaged app: Electron
  // loadFile()s dist/index.html, where the default "/" base would resolve
  // /assets/* against the filesystem root and black-screen the window.
  base: "./",
  plugins: [react(), tailwind()],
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
