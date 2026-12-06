import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname),
      // Next turns `import "server-only"` into a no-op on the server at compile time; tests run on the server too.
      "server-only": path.resolve(import.meta.dirname, "node_modules/next/dist/compiled/server-only/empty.js"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Many files launch their own headless Chrome and decode HEIC/PDF pages. With one worker per core
    // the load average passes 80, so Chrome start-ups and renders time out at random. Three workers
    // run the whole suite in about the same time (no slower than the default on an 8-core Mac).
    maxWorkers: 3,
    // Chrome renders and PDF/HEIC work are correct but slow on a busy machine; 5 s was too tight. A stalled Chrome start-up is retried once in lib/render/chrome.ts.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
