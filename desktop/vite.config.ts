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
  build: { target: "chrome120" },
});
