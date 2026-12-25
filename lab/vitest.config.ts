import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  envPrefix: [],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../src", import.meta.url)),
      zod: fileURLToPath(import.meta.resolve("zod")),
    },
  },
  test: { environment: "node", include: ["tests/**/*.test.ts"] },
});
