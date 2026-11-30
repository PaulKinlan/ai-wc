import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, "src/ai-date-input.ts"),
      name: "AiDateInput",
      fileName: (format: string) => `ai-date-input.${format}.js`,
    },
    rollupOptions: {
      external: ["@ai-wc/core"],
      output: { globals: { "@ai-wc/core": "AiCore" } },
    },
  },
});
