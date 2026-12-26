import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// Bundle shared TS and the catalog for Node, outside the browser's file allowlist.
export default defineConfig(({mode})=>({
  envDir: false, envPrefix: [], publicDir: false,
  resolve: { alias: {
    "@": fileURLToPath(new URL("../src", import.meta.url)),
    zod: fileURLToPath(import.meta.resolve("zod")),
  } },
  ssr: { noExternal: ["zod"] },
  build: mode==="offline" ? {
    ssr: "server/recalculate.ts", outDir: ".cache/offline", target: "node24", minify: false,
    rolldownOptions: { output: { entryFileNames: "recalculate.mjs" } },
  } : {
    ssr: "server/start.ts", outDir: ".cache/api", target: "node24", minify: false,
    rolldownOptions: { external: ["vite"], output: { entryFileNames: "start.mjs" } },
  },
}));
