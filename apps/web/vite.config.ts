import { defineConfig } from "vite";

/**
 * The dashboard bundle never reads the environment: no VITE_ variables exist, and the prefix below
 * matches nothing the lab sets, so no configuration or secret can be inlined into built assets.
 * In development, /api is proxied to the loopback API; in the lab, Express serves the built files.
 */
export default defineConfig({
  envPrefix: "F402_PUBLIC_UI_",
  envDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:3402" },
  },
});
