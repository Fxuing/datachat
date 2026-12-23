import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const validSecret = "test-secret-test-secret-test-secret-32";

describe("loadConfig", () => {
  it("defaults an empty PORT to 8080", () => {
    const config = loadConfig({ APP_SECRET: validSecret, PORT: "" });
    expect(config.port).toBe(8080);
  });

  it("rejects an out-of-range PORT", () => {
    expect(() => loadConfig({ APP_SECRET: validSecret, PORT: "70000" })).toThrow(/PORT/);
  });

  it("rejects an unknown LOG_LEVEL", () => {
    expect(() => loadConfig({ APP_SECRET: validSecret, LOG_LEVEL: "verbose" })).toThrow(
      /LOG_LEVEL/,
    );
  });

  it("rejects the placeholder APP_SECRET", () => {
    expect(() =>
      loadConfig({ APP_SECRET: "replace-with-at-least-32-random-characters" }),
    ).toThrow("APP_SECRET must be a real random secret");
  });

  it("trims ADMIN_USERNAME and applies its length bounds", () => {
    expect(loadConfig({ APP_SECRET: validSecret, ADMIN_USERNAME: "  admin  " }).adminUsername).toBe(
      "admin",
    );
    expect(() => loadConfig({ APP_SECRET: validSecret, ADMIN_USERNAME: "a" })).toThrow(
      /ADMIN_USERNAME/,
    );
    expect(() =>
      loadConfig({ APP_SECRET: validSecret, ADMIN_USERNAME: "a".repeat(65) }),
    ).toThrow(/ADMIN_USERNAME/);
  });

  it("rejects an ADMIN_PASSWORD longer than 200 characters", () => {
    expect(() =>
      loadConfig({ APP_SECRET: validSecret, ADMIN_PASSWORD: "x".repeat(201) }),
    ).toThrow(/ADMIN_PASSWORD/);
  });

  it("treats an empty ADMIN_PASSWORD as unset", () => {
    const config = loadConfig({ APP_SECRET: validSecret, ADMIN_PASSWORD: "" });
    expect(config.adminPassword).toBeUndefined();
  });

  it("resolves a relative DATA_DIR against the repo root", () => {
    const config = loadConfig({ APP_SECRET: validSecret, DATA_DIR: "./data" });
    expect(path.isAbsolute(config.dataDir)).toBe(true);
    expect(path.basename(config.dataDir)).toBe("data");
    expect(config.dataDir).toBe(path.resolve(import.meta.dirname, "../../../data"));
  });

  it("applies query defaults and overrides", () => {
    const defaults = loadConfig({ APP_SECRET: validSecret });
    expect(defaults).toMatchObject({
      queryMaxRows: 100_000,
      queryPreviewRows: 200,
      queryTimeoutMs: 30_000,
    });
    const custom = loadConfig({
      APP_SECRET: validSecret,
      QUERY_MAX_ROWS: "50",
      QUERY_PREVIEW_ROWS: "5",
      QUERY_TIMEOUT_MS: "1000",
    });
    expect(custom).toMatchObject({
      queryMaxRows: 50,
      queryPreviewRows: 5,
      queryTimeoutMs: 1000,
    });
    expect(() => loadConfig({ APP_SECRET: validSecret, QUERY_MAX_ROWS: "0" })).toThrow(
      /QUERY_MAX_ROWS/,
    );
  });

  it("defaults MCP private hosts to blocked and parses the escape hatch", () => {
    expect(loadConfig({ APP_SECRET: validSecret }).mcpAllowPrivateHosts).toBe(false);
    expect(
      loadConfig({ APP_SECRET: validSecret, MCP_ALLOW_PRIVATE_HOSTS: "true" })
        .mcpAllowPrivateHosts,
    ).toBe(true);
    expect(
      loadConfig({ APP_SECRET: validSecret, MCP_ALLOW_PRIVATE_HOSTS: "false" })
        .mcpAllowPrivateHosts,
    ).toBe(false);
  });

  it("parses COOKIE_SECURE overrides", () => {
    expect(loadConfig({ APP_SECRET: validSecret }).cookieSecure).toBeUndefined();
    expect(
      loadConfig({ APP_SECRET: validSecret, COOKIE_SECURE: "false" }).cookieSecure,
    ).toBe(false);
    expect(
      loadConfig({ APP_SECRET: validSecret, COOKIE_SECURE: "true" }).cookieSecure,
    ).toBe(true);
  });

  it("parses a minimal valid env", () => {
    const config = loadConfig({ APP_SECRET: validSecret });
    expect(config).toMatchObject({
      port: 8080,
      appSecret: validSecret,
      logLevel: "info",
      adminUsername: "admin",
      isProduction: false,
    });
    expect(config.dbPath).toBe(path.join(config.dataDir, "datachat.db"));
  });

  it("applies watermark defaults, overrides, and rejects out-of-range values", () => {
    const defaults = loadConfig({ APP_SECRET: validSecret });
    expect(defaults).toMatchObject({
      watermarkEnabled: false,
      watermarkText: undefined,
      watermarkShowUser: true,
      watermarkShowTime: false,
      watermarkOpacity: 0.08,
      watermarkFontSize: 14,
      watermarkAngle: -24,
      watermarkGapX: 220,
      watermarkGapY: 150,
    });

    const custom = loadConfig({
      APP_SECRET: validSecret,
      WATERMARK_ENABLED: "1",
      WATERMARK_TEXT: "  机密数据\\n请勿外传  ",
      WATERMARK_SHOW_USER: "0",
      WATERMARK_SHOW_TIME: "true",
      WATERMARK_OPACITY: "0.15",
      WATERMARK_FONT_SIZE: "18",
      WATERMARK_ANGLE: "-30",
      WATERMARK_GAP_X: "280",
      WATERMARK_GAP_Y: "180",
    });
    expect(custom).toMatchObject({
      watermarkEnabled: true,
      watermarkText: "机密数据\\n请勿外传",
      watermarkShowUser: false,
      watermarkShowTime: true,
      watermarkOpacity: 0.15,
      watermarkFontSize: 18,
      watermarkAngle: -30,
      watermarkGapX: 280,
      watermarkGapY: 180,
    });

    expect(() => loadConfig({ APP_SECRET: validSecret, WATERMARK_OPACITY: "0.9" })).toThrow(
      /WATERMARK_OPACITY/,
    );
    expect(() => loadConfig({ APP_SECRET: validSecret, WATERMARK_FONT_SIZE: "6" })).toThrow(
      /WATERMARK_FONT_SIZE/,
    );
    expect(() => loadConfig({ APP_SECRET: validSecret, WATERMARK_ANGLE: "120" })).toThrow(
      /WATERMARK_ANGLE/,
    );
    expect(() => loadConfig({ APP_SECRET: validSecret, WATERMARK_GAP_X: "40" })).toThrow(
      /WATERMARK_GAP_X/,
    );
    expect(() => loadConfig({ APP_SECRET: validSecret, WATERMARK_GAP_Y: "700" })).toThrow(
      /WATERMARK_GAP_Y/,
    );
    expect(() =>
      loadConfig({ APP_SECRET: validSecret, WATERMARK_TEXT: "x".repeat(121) }),
    ).toThrow(/WATERMARK_TEXT/);
  });

  it("reads SANDBOX_URL binding and lets SKILL_SANDBOX_URL override it", () => {
    expect(
      loadConfig({ APP_SECRET: validSecret, SANDBOX_URL: "https://sandbox.internal" }).skillSandboxUrl,
    ).toBe("https://sandbox.internal");
    expect(
      loadConfig({
        APP_SECRET: validSecret,
        SANDBOX_URL: "https://sandbox.internal",
        SKILL_SANDBOX_URL: "http://127.0.0.1:8090",
      }).skillSandboxUrl,
    ).toBe("http://127.0.0.1:8090");
  });

  it("defaults DATA_DIR to tmpdir and TRUST_PROXY to true on Vercel while allowing overrides", () => {
    const vercelDefaults = loadConfig({ APP_SECRET: validSecret, VERCEL: "1" });
    expect(vercelDefaults.trustProxy).toBe(true);
    expect(vercelDefaults.dataDir).toBe(path.join(os.tmpdir(), "datachat-data"));

    const overridden = loadConfig({
      APP_SECRET: validSecret,
      VERCEL: "1",
      TRUST_PROXY: "false",
      DATA_DIR: "./custom-data",
    });
    expect(overridden.trustProxy).toBe(false);
    expect(overridden.dataDir).toBe(path.resolve(os.tmpdir(), "./custom-data"));

    const absoluteOverride = loadConfig({
      APP_SECRET: validSecret,
      VERCEL: "1",
      DATA_DIR: path.join(os.tmpdir(), "explicit-data"),
    });
    expect(absoluteOverride.dataDir).toBe(path.join(os.tmpdir(), "explicit-data"));
  });

  it("keeps Vercel server buildCommand focused on workspace deps and includes runtime assets", () => {
    const vercelConfigPath = path.resolve(import.meta.dirname, "../../../vercel.json");
    const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, "utf8")) as {
      services: {
        server: {
          entrypoint: string;
          buildCommand: string;
          functions?: Record<string, { includeFiles?: string }>;
        };
      };
    };

    const server = vercelConfig.services.server;
    expect(server.entrypoint).toBe("src/index.ts");
    expect(server.buildCommand).toContain("@datachat/datasource-sdk build");
    expect(server.buildCommand).toContain("@datachat/shared build");
    expect(server.buildCommand).not.toContain("@datachat/server build");

    const includeFiles = server.functions?.["src/index.ts"]?.includeFiles ?? "";
    expect(includeFiles).toContain("apps/server/drizzle/**");
    expect(includeFiles).toContain("agent/models.json");
    expect(includeFiles).toContain("agent/prompts/**");
    expect(includeFiles).toContain("agent/skills/**");
  });

  it("parses CORS_ORIGINS as trimmed non-empty origins", () => {
    const defaults = loadConfig({ APP_SECRET: validSecret });
    expect(defaults.corsOrigins).toEqual([]);
    const configured = loadConfig({
      APP_SECRET: validSecret,
      CORS_ORIGINS: " https://localhost , capacitor://localhost ,, ionic://localhost ",
    });
    expect(configured.corsOrigins).toEqual([
      "https://localhost",
      "capacitor://localhost",
      "ionic://localhost",
    ]);
  });
});
