import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    conditions: ["@ai-wc/source"],
  },
  test: {
    environment: "happy-dom",
    include: ["tests/**/*.test.ts"],
    restoreMocks: true,
  },
});
