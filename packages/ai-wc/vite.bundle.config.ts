import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = (rel: string) => resolve(__dirname, "..", rel);

export default defineConfig({
  resolve: {
    alias: {
      "@ai-wc/core": pkg("ai-core/src/index.ts"),
      "@ai-wc/provider": pkg("ai-provider/src/ai-provider.ts"),
      "@ai-wc/summarize": pkg("ai-summarize/src/ai-summarize.ts"),
      "@ai-wc/alt-text": pkg("ai-alt-text/src/ai-alt-text.ts"),
      "@ai-wc/form-fill": pkg("ai-form-fill/src/ai-form-fill.ts"),
      "@ai-wc/chat": pkg("ai-chat/src/ai-chat.ts"),
      "@ai-wc/translate": pkg("ai-translate/src/ai-translate.ts"),
      "@ai-wc/proofread": pkg("ai-proofread/src/ai-proofread.ts"),
      "@ai-wc/rewrite": pkg("ai-rewrite/src/ai-rewrite.ts"),
      "@ai-wc/date-input": pkg("ai-date-input/src/ai-date-input.ts"),
      "@ai-wc/image-input": pkg("ai-image-input/src/ai-image-input.ts"),
    },
  },
  build: {
    emptyOutDir: false,
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      formats: ["es"],
      fileName: () => "ai-wc.bundle.js",
    },
  },
});
