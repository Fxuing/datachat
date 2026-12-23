import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const rootDir = path.resolve(__dirname, "../..");

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@datachat/shared": path.resolve(rootDir, "packages/shared/src/index.ts"),
      "@datachat/client-core": path.resolve(rootDir, "packages/client-core/src/index.ts"),
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/test/setup.ts"],
    testTimeout: 30_000,
    maxWorkers: 2,
    hookTimeout: 30_000,
    css: false,
  },
});
