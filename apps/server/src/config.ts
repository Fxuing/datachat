import os from "node:os";
import path from "node:path";
import { z } from "zod";

/** Repo root: both `apps/server/src` and `apps/server/dist` sit three levels below it. */
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const PLACEHOLDER_SECRETS = new Set(["replace-with-at-least-32-random-characters"]);
const PLACEHOLDER_PASSWORDS = new Set(["change-me-now", "changeme", "password"]);

/** Treat blank env vars (e.g. `FOO=` in .env) as unset so defaults/optional apply. */
const emptyToUndefined = (value: unknown): unknown => (value === "" ? undefined : value);

const envSchema = z
  .object({
    PORT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(65535).default(8080),
    ),
    NODE_ENV: z.preprocess(
      emptyToUndefined,
      z.enum(["development", "test", "production"]).default("development"),
    ),
    APP_SECRET: z.string().min(32, "APP_SECRET 至少 32 个字符"),
    DATA_DIR: z.preprocess(emptyToUndefined, z.string().optional()),
    LOG_LEVEL: z.preprocess(
      emptyToUndefined,
      z
        .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
        .default("info"),
    ),
    SILICONFLOW_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
    SILICONFLOW_BASE_URL: z.string().url().default("https://api.siliconflow.cn/v1"),
    /** Optional OpenAI-compatible ASR endpoint (e.g. vLLM serving Qwen3-ASR-1.7B). */
    ASR_ENABLED: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .transform((value) => value === "true" || value === "1")
        .optional(),
    ),
    ASR_BASE_URL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .trim()
        .url()
        .refine((value) => {
          try {
            const protocol = new URL(value).protocol;
            return protocol === "http:" || protocol === "https:";
          } catch {
            return false;
          }
        }, "ASR_BASE_URL 必须以 http:// 或 https:// 开头")
        .optional(),
    ),
    ASR_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
    ASR_MODEL: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).max(200).default("qwen3-asr-1.7b"),
    ),
    ASR_LANGUAGE: z.preprocess(emptyToUndefined, z.string().trim().max(32).optional()),
    ASR_PROMPT: z.preprocess(emptyToUndefined, z.string().trim().max(1000).optional()),
    ASR_HOTKEY: z.preprocess(emptyToUndefined, z.string().trim().max(64).optional()),
    ASR_STREAMING: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("true")
        .transform((value) => value === "true" || value === "1"),
    ),
    ASR_MODE: z.preprocess(
      emptyToUndefined,
      z.enum(["batch", "chunked", "realtime"]).optional(),
    ),
    ASR_MAX_DURATION_SECONDS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(10).max(300).default(120),
    ),
    ASR_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(5_000).max(180_000).default(60_000),
    ),
    /** Comma-separated browser origins explicitly trusted for CSRF checks (proxy/TLS terminations). */
    APP_ORIGIN: z.preprocess(emptyToUndefined, z.string().optional()),
    /** Comma-separated browser or mobile shell origins allowed for cross-origin Bearer API calls. */
    CORS_ORIGINS: z.preprocess(emptyToUndefined, z.string().optional()),
    ADMIN_USERNAME: z
      .string()
      .trim()
      .min(2, "ADMIN_USERNAME 至少 2 个字符")
      .max(64, "ADMIN_USERNAME 最多 64 个字符")
      .default("admin"),
    ADMIN_PASSWORD: z.preprocess(emptyToUndefined, z.string().min(8).max(200).optional()),
    QUERY_MAX_ROWS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().positive().default(100_000),
    ),
    QUERY_PREVIEW_ROWS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().positive().default(200),
    ),
    QUERY_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().positive().default(30_000),
    ),
    /** Background retention sweep interval; 0 disables it (manual runs remain). */
    RETENTION_SWEEP_HOURS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(0).max(8760).default(0),
    ),
    /** Allow MCP http(s) endpoints on loopback/private/metadata addresses (tests only). */
    /** Trust X-Forwarded-* headers; enable only behind the bundled nginx or Vercel proxy. */
    TRUST_PROXY: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .transform((value) => value === "true" || value === "1")
        .optional(),
    ),
    /** Force the session cookie Secure flag; defaults to https when APP_ORIGIN is configured. */
    COOKIE_SECURE: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .transform((value) => value === "true" || value === "1")
        .optional(),
    ),
    MCP_ALLOW_PRIVATE_HOSTS: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("false")
        .transform((value) => value === "true" || value === "1"),
    ),
    /** Comma-separated npm package names or paths of external datasource driver plugins. */
    DATASOURCE_PLUGINS: z.preprocess(emptyToUndefined, z.string().optional()),
    /** Fail server startup if any plugin in DATASOURCE_PLUGINS fails to load. */
    DATASOURCE_PLUGINS_STRICT: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("false")
        .transform((value) => value === "true" || value === "1"),
    ),
    /** Allow admins to upload offline datasource driver plugins from the Web UI. */
    ALLOW_PLUGIN_UPLOAD: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("true")
        .transform((value) => value === "true" || value === "1"),
    ),
    /** Enable governed Python skill script execution via isolated sandbox sidecar (default false). */
    SKILL_SCRIPTS_ENABLED: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("false")
        .transform((value) => value === "true" || value === "1"),
    ),
    /** Enable ad-hoc Python code analysis tool via isolated sandbox sidecar (default false). */
    CODE_ANALYSIS_ENABLED: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("false")
        .transform((value) => value === "true" || value === "1"),
    ),
    /** Sandbox transport URL (`unix:///run/datachat-sandbox/sandbox.sock` or `http://sandbox:8090`). */
    SANDBOX_URL: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    SANDBOX_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    SKILL_SANDBOX_URL: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    /** Optional bearer token for HTTP sandbox authentication (never passed into script env). */
    SKILL_SANDBOX_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    SKILL_SCRIPT_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1_000).max(60_000).default(15_000),
    ),
    CODE_ANALYSIS_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1_000).max(60_000).default(20_000),
    ),
    CODE_ANALYSIS_MAX_IMAGES: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(0).max(8).default(4),
    ),
    CODE_ANALYSIS_MAX_IMAGE_BYTES: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1024).max(5 * 1024 * 1024).default(2 * 1024 * 1024),
    ),
    SKILL_SCRIPT_MAX_INPUT_ROWS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(200_000).default(50_000),
    ),
    SKILL_SCRIPT_MAX_OUTPUT_ROWS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(200_000).default(50_000),
    ),
    SKILL_SCRIPT_MAX_INPUT_BYTES: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1024).max(100 * 1024 * 1024).default(20 * 1024 * 1024),
    ),
    SKILL_SCRIPT_MAX_OUTPUT_BYTES: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1024).max(100 * 1024 * 1024).default(20 * 1024 * 1024),
    ),
    /** Optional white-label branding overrides (runtime env; defaults keep DataChat branding). */
    APP_TITLE: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(80).optional()),
    APP_SUBTITLE: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(120).optional()),
    APP_ICON: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(500).optional()),
    APP_FAVICON: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(500).optional()),
    /** Optional global page watermark settings (runtime env). */
    WATERMARK_ENABLED: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("false")
        .transform((value) => value === "true" || value === "1"),
    ),
    WATERMARK_TEXT: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(120).optional()),
    WATERMARK_SHOW_USER: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("true")
        .transform((value) => value === "true" || value === "1"),
    ),
    WATERMARK_SHOW_TIME: z.preprocess(
      emptyToUndefined,
      z
        .enum(["true", "false", "1", "0"])
        .default("false")
        .transform((value) => value === "true" || value === "1"),
    ),
    WATERMARK_OPACITY: z.preprocess(
      emptyToUndefined,
      z.coerce.number().min(0.02).max(0.5).default(0.08),
    ),
    WATERMARK_FONT_SIZE: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(10).max(48).default(14),
    ),
    WATERMARK_ANGLE: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(-90).max(90).default(-24),
    ),
    WATERMARK_GAP_X: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(80).max(600).default(220),
    ),
    WATERMARK_GAP_Y: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(60).max(600).default(150),
    ),
  })
  .superRefine((env, ctx) => {
    if (PLACEHOLDER_SECRETS.has(env.APP_SECRET.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["APP_SECRET"],
        message: "APP_SECRET must be a real random secret",
      });
    }
    if (
      env.ADMIN_PASSWORD !== undefined &&
      PLACEHOLDER_PASSWORDS.has(env.ADMIN_PASSWORD.trim())
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ADMIN_PASSWORD"],
        message: "ADMIN_PASSWORD must not be a placeholder value",
      });
    }
  });

export interface AppConfig {
  port: number;
  appSecret: string;
  dataDir: string;
  dbPath: string;
  /** Repo-level agent assets (models.json, prompts, skills). */
  agentDir: string;
  /** Pi credential store; kept out of the repo so it can be mounted as a volume. */
  agentAuthPath: string;
  logLevel: string;
  siliconflowApiKey?: string;
  siliconflowBaseUrl: string;
  asrEnabled?: boolean;
  asrBaseUrl?: string;
  asrApiKey?: string;
  asrModel?: string;
  asrLanguage?: string;
  asrPrompt?: string;
  asrHotkey?: string;
  asrStreaming?: boolean;
  asrMode?: "batch" | "chunked" | "realtime";
  asrMaxDurationSeconds?: number;
  asrTimeoutMs?: number;
  /** Normalized trusted origins from `APP_ORIGIN`, e.g. https://chat.example.com. */
  appOrigins: string[];
  /** Allowed cross-origin mobile/H5 origins from `CORS_ORIGINS` (e.g. https://localhost, capacitor://localhost). */
  corsOrigins?: string[];
  adminUsername: string;
  adminPassword?: string;
  isProduction: boolean;
  /** Explicit Secure flag for the session cookie; undefined means derive per request. */
  cookieSecure?: boolean;
  queryMaxRows: number;
  queryPreviewRows: number;
  queryTimeoutMs: number;
  /** Hours between automatic retention sweeps; 0 means manual-only. */
  retentionSweepHours: number;
  /** Whether MCP http(s) urls may target loopback/link-local/RFC1918 addresses. */
  mcpAllowPrivateHosts: boolean;
  trustProxy: boolean;
  /** External datasource driver plugin specifiers loaded at startup. */
  datasourcePlugins?: string[];
  datasourcePluginsStrict?: boolean;
  /** Allow admins to upload offline datasource driver plugins via the UI (default true). */
  allowPluginUpload?: boolean;
  /** Enable governed Python skill script execution (fail-closed default false). */
  skillScriptsEnabled?: boolean;
  /** Enable ad-hoc Python code analysis tool (fail-closed default false). */
  codeAnalysisEnabled?: boolean;
  skillSandboxUrl?: string;
  skillSandboxToken?: string;
  skillScriptTimeoutMs?: number;
  codeAnalysisTimeoutMs?: number;
  codeAnalysisMaxImages?: number;
  codeAnalysisMaxImageBytes?: number;
  skillScriptMaxInputRows?: number;
  skillScriptMaxOutputRows?: number;
  skillScriptMaxInputBytes?: number;
  skillScriptMaxOutputBytes?: number;
  /** Optional custom app title (default "DataChat"). */
  appTitle?: string;
  /** Optional custom sidebar subtitle (default "数据工作台"). */
  appSubtitle?: string;
  /** Optional custom logo URL, web path, or local file path (default "/logo.svg"). */
  appIcon?: string;
  /** Optional custom favicon URL, web path, or local file path (defaults to appIcon or "/favicon.svg"). */
  appFavicon?: string;
  /** Optional global page watermark settings (default disabled). */
  watermarkEnabled?: boolean;
  watermarkText?: string;
  watermarkShowUser?: boolean;
  watermarkShowTime?: boolean;
  watermarkOpacity?: number;
  watermarkFontSize?: number;
  watermarkAngle?: number;
  watermarkGapX?: number;
  watermarkGapY?: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  let parsed: z.infer<typeof envSchema>;
  try {
    parsed = envSchema.parse(env);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new Error(
        "Invalid env: " +
          error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      );
    }
    throw error;
  }

  const isVercel = Boolean(env.VERCEL && env.VERCEL !== "0" && env.VERCEL !== "false");
  const rawDataDir = parsed.DATA_DIR ?? (isVercel ? path.join(os.tmpdir(), "datachat-data") : "./data");
  const trustProxy = parsed.TRUST_PROXY ?? isVercel;

  // Resolve relative data dirs against the repo root locally, or os.tmpdir() on
  // Vercel where the deployment bundle directory (/var/task) is read-only.
  const dataDir = path.isAbsolute(rawDataDir)
    ? rawDataDir
    : path.resolve(isVercel ? os.tmpdir() : REPO_ROOT, rawDataDir);

  return {
    port: parsed.PORT,
    appSecret: parsed.APP_SECRET,
    dataDir,
    dbPath: path.join(dataDir, "datachat.db"),
    agentDir: path.resolve(REPO_ROOT, "agent"),
    agentAuthPath: path.join(dataDir, "agent", "auth.json"),
    logLevel: parsed.LOG_LEVEL,
    siliconflowApiKey: parsed.SILICONFLOW_API_KEY,
    siliconflowBaseUrl: parsed.SILICONFLOW_BASE_URL,
    asrEnabled: parsed.ASR_ENABLED,
    asrBaseUrl: parsed.ASR_BASE_URL,
    asrApiKey: parsed.ASR_API_KEY,
    asrModel: parsed.ASR_MODEL,
    asrLanguage: parsed.ASR_LANGUAGE,
    asrPrompt: parsed.ASR_PROMPT,
    asrHotkey: parsed.ASR_HOTKEY,
    asrStreaming: parsed.ASR_STREAMING,
    asrMode: parsed.ASR_MODE,
    asrMaxDurationSeconds: parsed.ASR_MAX_DURATION_SECONDS,
    asrTimeoutMs: parsed.ASR_TIMEOUT_MS,
    appOrigins: (parsed.APP_ORIGIN ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    corsOrigins: (parsed.CORS_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    adminUsername: parsed.ADMIN_USERNAME,
    adminPassword: parsed.ADMIN_PASSWORD,
    isProduction: parsed.NODE_ENV === "production",
    cookieSecure: parsed.COOKIE_SECURE,
    queryMaxRows: parsed.QUERY_MAX_ROWS,
    queryPreviewRows: parsed.QUERY_PREVIEW_ROWS,
    queryTimeoutMs: parsed.QUERY_TIMEOUT_MS,
    retentionSweepHours: parsed.RETENTION_SWEEP_HOURS,
    mcpAllowPrivateHosts: parsed.MCP_ALLOW_PRIVATE_HOSTS,
    trustProxy,
    datasourcePlugins: (parsed.DATASOURCE_PLUGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    datasourcePluginsStrict: parsed.DATASOURCE_PLUGINS_STRICT,
    allowPluginUpload: parsed.ALLOW_PLUGIN_UPLOAD,
    skillScriptsEnabled: parsed.SKILL_SCRIPTS_ENABLED,
    codeAnalysisEnabled: parsed.CODE_ANALYSIS_ENABLED,
    skillSandboxUrl: parsed.SKILL_SANDBOX_URL ?? parsed.SANDBOX_URL,
    skillSandboxToken: parsed.SKILL_SANDBOX_TOKEN ?? parsed.SANDBOX_TOKEN,
    skillScriptTimeoutMs: parsed.SKILL_SCRIPT_TIMEOUT_MS,
    codeAnalysisTimeoutMs: parsed.CODE_ANALYSIS_TIMEOUT_MS,
    codeAnalysisMaxImages: parsed.CODE_ANALYSIS_MAX_IMAGES,
    codeAnalysisMaxImageBytes: parsed.CODE_ANALYSIS_MAX_IMAGE_BYTES,
    skillScriptMaxInputRows: parsed.SKILL_SCRIPT_MAX_INPUT_ROWS,
    skillScriptMaxOutputRows: parsed.SKILL_SCRIPT_MAX_OUTPUT_ROWS,
    skillScriptMaxInputBytes: parsed.SKILL_SCRIPT_MAX_INPUT_BYTES,
    skillScriptMaxOutputBytes: parsed.SKILL_SCRIPT_MAX_OUTPUT_BYTES,
    appTitle: parsed.APP_TITLE,
    appSubtitle: parsed.APP_SUBTITLE,
    appIcon: parsed.APP_ICON,
    appFavicon: parsed.APP_FAVICON,
    watermarkEnabled: parsed.WATERMARK_ENABLED,
    watermarkText: parsed.WATERMARK_TEXT,
    watermarkShowUser: parsed.WATERMARK_SHOW_USER,
    watermarkShowTime: parsed.WATERMARK_SHOW_TIME,
    watermarkOpacity: parsed.WATERMARK_OPACITY,
    watermarkFontSize: parsed.WATERMARK_FONT_SIZE,
    watermarkAngle: parsed.WATERMARK_ANGLE,
    watermarkGapX: parsed.WATERMARK_GAP_X,
    watermarkGapY: parsed.WATERMARK_GAP_Y,
  };
}
