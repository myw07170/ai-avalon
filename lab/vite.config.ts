import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const web = fileURLToPath(new URL("./web", import.meta.url));

export default defineConfig({
  root: web,
  envDir: false,
  envPrefix: [],
  publicDir: false,
  css: { postcss: { plugins: [] } },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: { strict: true, allow: [web, fileURLToPath(new URL("./node_modules", import.meta.url))] },
  },
  build: { outDir: "../dist", emptyOutDir: true },
});
