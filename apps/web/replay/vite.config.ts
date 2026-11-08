import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { replayTracesPlugin } from "./build-traces.ts";

/**
 * The separate static replay build (pnpm replay:build). Its own root and entry, so the dashboard, its
 * API client and the lazy lab-controls chunk (ADR-059) are outside the module graph. Relative base, so
 * the output works under any repository subpath. No environment prefix the lab sets, no env files, no
 * proxy, no source maps.
 */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  envPrefix: "F402_PUBLIC_UI_",
  envDir: false,
  publicDir: false,
  plugins: [replayTracesPlugin()],
  build: {
    outDir: fileURLToPath(new URL("../build/replay", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    assetsDir: "assets",
  },
});
