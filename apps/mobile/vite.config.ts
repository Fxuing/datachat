import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

const rootDir = path.resolve(__dirname, "../..");

function readPort(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} 必须是 1-65535 之间的整数，当前值：${value}`);
  }
  return port;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, rootDir, "");
  const mobilePort = readPort(env.MOBILE_PORT, 5174, "MOBILE_PORT");
  const serverPort = readPort(env.PORT, 8080, "PORT");

  return {
    envDir: rootDir,
    plugins: [react()],
    resolve: {
      alias: {
        "@datachat/shared": path.resolve(rootDir, "packages/shared/src/index.ts"),
        "@datachat/client-core": path.resolve(rootDir, "packages/client-core/src/index.ts"),
      },
    },
    build: {
      // Compatible with older Android WebView / iOS WKWebView versions in field devices.
      target: ["es2019", "chrome80", "safari13"],
    },
    server: {
      host: true,
      port: mobilePort,
      proxy: {
        "/api": `http://localhost:${serverPort}`,
      },
    },
    preview: {
      host: true,
      port: mobilePort,
    },
  };
});
