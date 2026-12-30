import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { display } from "./scripts/version.mjs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig({
  clearScreen: false,
  define: { __VERSION__: JSON.stringify(display(version)) },
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: ["es2022", "safari15"], chunkSizeWarningLimit: 2000 },
});
