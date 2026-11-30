import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  build: {
    lib: {
      entry: {
        index: resolve(__dirname, "src/index.ts"),
        core: resolve(__dirname, "src/core.ts"),
        provider: resolve(__dirname, "src/provider.ts"),
        summarize: resolve(__dirname, "src/summarize.ts"),
        "alt-text": resolve(__dirname, "src/alt-text.ts"),
        "form-fill": resolve(__dirname, "src/form-fill.ts"),
        chat: resolve(__dirname, "src/chat.ts"),
        translate: resolve(__dirname, "src/translate.ts"),
        proofread: resolve(__dirname, "src/proofread.ts"),
        rewrite: resolve(__dirname, "src/rewrite.ts"),
        "date-input": resolve(__dirname, "src/date-input.ts"),
        "image-input": resolve(__dirname, "src/image-input.ts"),
      },
      formats: ["es"],
      fileName: (_format, entryName) => `${entryName}.es.js`,
    },
    rollupOptions: {
      external: [/^@ai-wc\//],
    },
  },
});
