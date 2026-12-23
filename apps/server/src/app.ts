import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { healthRoutes } from "./routes/health.js";
import { brandingRoutes } from "./routes/branding.js";
import { authRoutes, isBearerAuthMode } from "./routes/auth.js";
import { extractBearerToken, registerAuthGuards, SESSION_COOKIE } from "./auth/guard.js";
import { createSessionSigner } from "./auth/jwt.js";
import { adminUserRoutes } from "./routes/admin-users.js";
import { adminDepartmentRoutes } from "./routes/admin-departments.js";
import { adminDatasourcePluginRoutes } from "./routes/admin-datasource-plugins.js";
import { adminDataScopeRoutes } from "./routes/admin-data-scope.js";
import { adminDatasourceHealthRoutes } from "./routes/admin-datasource-health.js";
import { adminSemanticRoutes } from "./routes/admin-semantic.js";
import { adminRoleRoutes } from "./routes/admin-roles.js";
import { adminSkillRoutes } from "./routes/admin-skills.js";
import { adminMcpRoutes } from "./routes/admin-mcp.js";
import { adminAuditRoutes } from "./routes/admin-audit.js";
import { adminSettingsRoutes } from "./routes/admin-settings.js";
import { asrRoutes } from "./routes/asr.js";
import { registerAsrRealtimeProxy } from "./routes/asr-realtime.js";
import type { AsrWebSocketFactory } from "./services/asr.js";
import { datasourceRoutes } from "./routes/datasources.js";
import { skillRoutes } from "./routes/skills.js";
import { datasourceSchemaRoutes } from "./routes/datasource-schema.js";
import { modelsRoutes } from "./routes/models.js";
import { conversationRoutes } from "./routes/conversations.js";
import { conversationAttachmentRoutes } from "./routes/conversation-attachments.js";
import { conversationFileRoutes } from "./routes/conversation-files.js";
import { fileDatasetRoutes } from "./routes/file-datasets.js";
import { FILE_MAX_FILES_PER_UPLOAD, FILE_MAX_SIZE_BYTES } from "./services/file-import.js";
import { questionRoutes } from "./routes/questions.js";
import { visualCaptureRoutes } from "./routes/visual-captures.js";
import { artifactRoutes } from "./routes/artifacts.js";
import { runRoutes } from "./routes/runs.js";
import { reportRoutes } from "./routes/reports.js";
import { dashboardRoutes } from "./routes/dashboards.js";
import { shareRoutes } from "./routes/shares.js";
import { PoolRegistry } from "./agent/datasource/pool.js";
import { DriverRegistry } from "./drivers/registry.js";
import { loadPersistedDatasourcePlugins } from "./services/datasource-plugins.js";
import { RuntimeManager } from "./agent/runtime.js";
import { ModelRuntimeManager } from "./agent/model-runtime.js";
import { seedLegacyLlmProvider } from "./services/llm-catalog.js";
import { llmProviderRoutes } from "./routes/admin-llm-providers.js";
import { opsRoutes } from "./routes/ops.js";
import { createRetentionService, type RetentionService } from "./services/ops-retention.js";
import { scheduledTaskRoutes } from "./routes/scheduled-tasks.js";
import { notificationRoutes } from "./routes/notifications.js";
import { feedbackRoutes } from "./routes/feedback.js";
import { adminFeedbackRoutes } from "./routes/admin-feedback.js";
import { memoryRoutes } from "./routes/memories.js";
import { openV1Routes } from "./routes/open-v1.js";
import { adminOpenPlatformRoutes } from "./routes/admin-open-platform.js";
import { createScheduledTaskService, type ScheduledTaskService } from "./services/scheduled-tasks.js";
import { ArtifactStore } from "./services/artifacts.js";
import { createRunSuggestionsService } from "./services/suggestions.js";
import { OpenRateLimiter } from "./services/open-platform-auth.js";
import { OpenWebhookService } from "./services/open-platform-webhook.js";
import { OpenExecutionService } from "./services/open-platform-execution.js";
import {
  DatasourceBenchmarkService,
  type BenchmarkAgentRunner,
  type BenchmarkLlmGenerator,
} from "./services/datasource-benchmark.js";
import type { AppConfig } from "./config.js";
import type { Db } from "./db/client.js";

export interface BuildAppOptions {
  config: AppConfig;
  db: Db;
  /** Only skips registering the plugin for isolated unit tests; there is no global limit. */
  enableRateLimit?: boolean;
  /** Reuse the shared model catalog manager so provider edits invalidate the runtime. */
  modelRuntime?: ModelRuntimeManager;
  /** Test seam; production passes the manager created in index.ts. */
  agentRuntime?: RuntimeManager;
  /** Reuse stores created by the production entrypoint. */
  artifacts?: ArtifactStore;
  pools?: PoolRegistry;
  /** Test seam; production creates a registry and loads DATASOURCE_PLUGINS. */
  drivers?: DriverRegistry;
  /** Test seam; shortens the MCP connection test timeout. */
  mcpTestTimeoutMs?: number;
  /** Reuse the retention service so the scheduler and routes share one lock. */
  retention?: RetentionService;
  /** Reuse the scheduled task service so the scheduler and routes share one instance. */
  scheduledTasks?: ScheduledTaskService;
  /** Test seam for post-reply follow-up suggestion generation. */
  suggestionsGenerator?: (prompt: string) => Promise<string>;
  /** Test seam for Open Platform outbound webhook HTTP calls. */
  openWebhookFetch?: typeof fetch;
  /** Test seam for Open Platform sync execution timeout. */
  openSyncTimeoutMs?: number;
  /** Test seam for datasource benchmark AI checkup/refinement generation. */
  benchmarkLlmGenerator?: BenchmarkLlmGenerator;
  /** Test seam for datasource online benchmark agent execution. */
  benchmarkAgentRunner?: BenchmarkAgentRunner;
  /** Test seam for OpenAI-compatible ASR HTTP requests. */
  asrFetch?: typeof fetch;
  /** Test seam for OpenAI/vLLM-compatible `/v1/realtime` WebSocket connections. */
  asrWebSocketFactory?: AsrWebSocketFactory;
}

export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Normalize an origin for mobile/H5 CORS allowlisting.
 * Node's `URL.origin` evaluates to `"null"` for non-special schemes like
 * `capacitor:` and `ionic:`, so reconstruct those explicitly.
 */
export function normalizeCorsOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.origin;
    }
    if ((url.protocol === "capacitor:" || url.protocol === "ionic:") && url.host) {
      return `${url.protocol}//${url.host.toLowerCase()}`;
    }
    return null;
  } catch {
    return null;
  }
}

function hostWithScheme(host: string, scheme: string): string {
  const normalized = host.trim().toLowerCase();
  const defaultPort = scheme === "https" ? ":443" : ":80";
  return normalized.endsWith(defaultPort)
    ? normalized.slice(0, -defaultPort.length)
    : normalized;
}

/** Compare scheme + host + port, treating :80/:443 as the scheme default. */
export function isSameOrigin(origin: string, protocol: string, host: string): boolean {
  const url = new URL(origin);
  const scheme = protocol.replace(/:$/, "");
  if (url.protocol !== `${scheme}:`) return false;
  return hostWithScheme(url.host, scheme) === hostWithScheme(host, scheme);
}

export async function buildApp({
  config,
  db,
  enableRateLimit = true,
  modelRuntime: injectedModelRuntime,
  agentRuntime: injectedAgentRuntime,
  artifacts: injectedArtifacts,
  pools: injectedPools,
  drivers: injectedDrivers,
  mcpTestTimeoutMs,
  retention: injectedRetention,
  scheduledTasks: injectedScheduledTasks,
  suggestionsGenerator,
  openWebhookFetch,
  openSyncTimeoutMs,
  benchmarkLlmGenerator,
  benchmarkAgentRunner,
  asrFetch,
  asrWebSocketFactory,
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy,
  });
  const signer = createSessionSigner(config.appSecret);

  await app.register(import("@fastify/cookie"));
  await app.register(import("@fastify/multipart"), {
    limits: {
      fileSize: FILE_MAX_SIZE_BYTES,
      files: FILE_MAX_FILES_PER_UPLOAD,
      fields: 20,
      fieldSize: 64 * 1024,
    },
  });
  // Global limiting is off by design (`global: false`); individual routes opt in via
  // `config: { rateLimit: { max, timeWindow } }`.
  if (enableRateLimit) {
    await app.register(import("@fastify/rate-limit"), { global: false });
  }

  // CSRF: SameSite=Lax plus a same-origin check for state-changing requests.
  // Browsers send Origin (or Referer on older clients); compare the full origin,
  // not just Host, so http://host cannot post to https://host and default ports
  // normalize correctly. APP_ORIGIN is the escape hatch for reverse proxies.
  const trustedOrigins = new Set(
    config.appOrigins.map((value) => normalizeOrigin(value)).filter((value): value is string => Boolean(value)),
  );
  const allowedCorsOrigins = new Set(
    (config.corsOrigins ?? [])
      .map((value) => normalizeCorsOrigin(value))
      .filter((value): value is string => Boolean(value)),
  );

  if (allowedCorsOrigins.size > 0) {
    app.addHook("onRequest", async (request, reply) => {
      const rawOrigin =
        typeof request.headers.origin === "string" ? request.headers.origin : undefined;
      if (!rawOrigin) return;
      const normalized = normalizeCorsOrigin(rawOrigin);
      if (!normalized || !allowedCorsOrigins.has(normalized)) return;

      reply.header("Access-Control-Allow-Origin", rawOrigin);
      reply.header("Vary", "Origin");
      reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      reply.header(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Auth-Mode, Last-Event-ID",
      );
      reply.header("Access-Control-Max-Age", "600");

      if (request.method === "OPTIONS") {
        return reply.code(204).send();
      }
    });
  }

  app.addHook("preHandler", async (request, reply) => {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    // Open Platform endpoints authenticate strictly via Bearer / X-API-Key, never session cookies.
    if (request.url.startsWith("/api/open/")) return;
    const hasSessionCookie = Boolean(request.cookies[SESSION_COOKIE]);
    // Pure Bearer requests do not carry ambient session cookies and cannot suffer cookie CSRF.
    if (!hasSessionCookie && extractBearerToken(request)) return;
    if (
      !hasSessionCookie &&
      request.method === "POST" &&
      request.url.split("?")[0] === "/api/auth/login" &&
      isBearerAuthMode(request)
    ) {
      const loginCandidate = request.headers.origin ?? request.headers.referer;
      if (!loginCandidate) return;
      const loginCorsOrigin = normalizeCorsOrigin(loginCandidate);
      if (loginCorsOrigin && allowedCorsOrigins.has(loginCorsOrigin)) return;
    }
    const candidate = request.headers.origin ?? request.headers.referer;
    if (!candidate) return;
    const origin = normalizeOrigin(candidate);
    if (!origin) {
      return reply.code(403).send({ error: { code: "CSRF", message: "非法 Origin" } });
    }
    if (trustedOrigins.has(origin)) return;
    const host = request.headers.host;
    if (!host || !isSameOrigin(origin, request.protocol, host)) {
      return reply.code(403).send({ error: { code: "CSRF", message: "跨站请求被拒绝" } });
    }
  });

  // Import the legacy SiliconFlow config once so existing deployments keep working.
  seedLegacyLlmProvider(db, config);
  const modelRuntime = injectedModelRuntime ?? new ModelRuntimeManager(config, db);

  registerAuthGuards(app, { signer, db });
  await app.register(healthRoutes, { db });
  await app.register(brandingRoutes, { config });
  await app.register(authRoutes, { config, db, signer });
  await app.register(adminUserRoutes, { db });
  await app.register(adminDepartmentRoutes, { db });
  const drivers = injectedDrivers ?? new DriverRegistry();
  const pluginLog = (
    level: "info" | "warn" | "error",
    message: string,
    detail?: Record<string, unknown>,
  ) => {
    if (level === "error") app.log.error(detail ?? {}, message);
    else if (level === "warn") app.log.warn(detail ?? {}, message);
    else app.log.info(detail ?? {}, message);
  };
  if (!injectedDrivers && (config.datasourcePlugins?.length ?? 0) > 0) {
    await drivers.loadExternalPlugins(config.datasourcePlugins ?? [], {
      strict: config.datasourcePluginsStrict,
      log: pluginLog,
    });
  }
  if (!injectedDrivers) {
    await loadPersistedDatasourcePlugins({ db, config, drivers, log: pluginLog });
  }

  await app.register(adminDataScopeRoutes, { db, drivers });
  await app.register(adminRoleRoutes, { db });
  await app.register(adminSkillRoutes, { db, agentDir: config.agentDir });
  await app.register(adminMcpRoutes, { db, config, mcpTestTimeoutMs });
  await app.register(adminAuditRoutes, { db });
  await app.register(adminSettingsRoutes, { db, config, getRuntime: () => modelRuntime.get() });
  await app.register(asrRoutes, {
    db,
    config,
    fetchImpl: asrFetch,
    webSocketFactory: asrWebSocketFactory,
  });
  registerAsrRealtimeProxy({
    app,
    db,
    config,
    signer,
    webSocketFactory: asrWebSocketFactory,
    isAllowedOrigin: (req) => {
      const candidate =
        (typeof req.headers.origin === "string" ? req.headers.origin : undefined) ??
        (typeof req.headers.referer === "string" ? req.headers.referer : undefined);
      if (!candidate) return true;
      const origin = normalizeOrigin(candidate);
      if (!origin) return false;
      if (trustedOrigins.has(origin)) return true;
      const host = req.headers.host;
      const protoHeader = req.headers["x-forwarded-proto"];
      const protocol =
        config.trustProxy && typeof protoHeader === "string"
          ? protoHeader.split(",")[0]!.trim()
          : (req.socket as { encrypted?: boolean }).encrypted
            ? "https"
            : "http";
      return Boolean(host && isSameOrigin(origin, protocol, host));
    },
  });
  await app.register(llmProviderRoutes, { db, config, manager: modelRuntime });
  const artifacts =
    injectedArtifacts ??
    new ArtifactStore(db, path.join(config.dataDir, "artifacts"));
  await artifacts.init();
  const pools = injectedPools ?? new PoolRegistry(drivers);
  const benchmarkService = new DatasourceBenchmarkService({
    db,
    config,
    pools,
    artifacts,
    drivers,
    getModelRuntime: () => modelRuntime.get(),
    ...(benchmarkLlmGenerator ? { llmGenerator: benchmarkLlmGenerator } : {}),
    ...(benchmarkAgentRunner ? { agentRunner: benchmarkAgentRunner } : {}),
  });
  await app.register(adminSemanticRoutes, { db, drivers, benchmarkService });
  await app.register(adminDatasourceHealthRoutes, { db, benchmarkService });
  const agentRuntime =
    injectedAgentRuntime ??
    new RuntimeManager({
      config,
      db,
      pools,
      artifacts,
      drivers,
      getModelRuntime: () => modelRuntime.get(),
    });
  const retention =
    injectedRetention ??
    createRetentionService({ db, config, runtime: agentRuntime, artifacts });
  const scheduledTasks =
    injectedScheduledTasks ??
    createScheduledTaskService({ db, config, pools, artifacts, runtime: agentRuntime });
  await app.register(datasourceRoutes, { config, db, pools, drivers });
  await app.register(adminDatasourcePluginRoutes, { config, db, pools, drivers });
  await app.register(skillRoutes, { db });
  await app.register(datasourceSchemaRoutes, { config, db, pools, drivers });
  await app.register(modelsRoutes, { config, db, getRuntime: () => modelRuntime.get() });
  await app.register(conversationRoutes, {
    config,
    db,
    artifacts,
    runtime: agentRuntime,
    getRuntime: () => modelRuntime.get(),
  });
  await app.register(conversationFileRoutes, {
    config,
    db,
    runtime: agentRuntime,
    getRuntime: () => modelRuntime.get(),
  });
  await app.register(conversationAttachmentRoutes, {
    config,
    db,
    runtime: agentRuntime,
    getRuntime: () => modelRuntime.get(),
  });
  await app.register(fileDatasetRoutes, {
    config,
    db,
    runtime: agentRuntime,
    getRuntime: () => modelRuntime.get(),
  });
  await app.register(questionRoutes, { db, runtime: agentRuntime });
  await app.register(visualCaptureRoutes, { db, runtime: agentRuntime });
  await app.register(artifactRoutes, { db, artifacts });
  await app.register(reportRoutes, { db, artifacts });
  await app.register(dashboardRoutes, { config, db, pools, artifacts, drivers });
  await app.register(shareRoutes, { db, artifacts, config });
  const runSuggestions = createRunSuggestionsService({
    db,
    config,
    getModelRuntime: () => modelRuntime.get(),
    ...(suggestionsGenerator ? { generateOverride: suggestionsGenerator } : {}),
    log: (event, data) => console.info(JSON.stringify({ event, ...data })),
  });
  await app.register(runRoutes, { db, runtime: agentRuntime, suggestions: runSuggestions });
  await app.register(opsRoutes, { db, dataDir: config.dataDir, retention });
  await app.register(scheduledTaskRoutes, { db, scheduledTasks });
  await app.register(notificationRoutes, { db });
  await app.register(feedbackRoutes, { db, config });
  await app.register(adminFeedbackRoutes, { db, config });
  await app.register(memoryRoutes, { db });

  const openRateLimiter = new OpenRateLimiter();
  const openWebhooks = new OpenWebhookService({
    db,
    config,
    ...(openWebhookFetch ? { fetchImpl: openWebhookFetch, retryDelaysMs: [10] } : {}),
  });
  const openExecution = new OpenExecutionService({
    db,
    config,
    artifacts,
    runtime: agentRuntime,
    webhooks: openWebhooks,
    getModelRuntime: () => modelRuntime.get(),
    ...(openSyncTimeoutMs !== undefined ? { syncTimeoutMs: openSyncTimeoutMs } : {}),
  });
  await app.register(openV1Routes, {
    db,
    artifacts,
    runtime: agentRuntime,
    execution: openExecution,
    rateLimiter: openRateLimiter,
  });
  await app.register(adminOpenPlatformRoutes, {
    db,
    config,
    execution: openExecution,
    webhooks: openWebhooks,
  });

  app.addHook("onClose", async () => {
    await benchmarkService.shutdown();
    await openExecution.shutdown();
    await openWebhooks.shutdown();
    await scheduledTasks.shutdown();
    await agentRuntime.shutdown();
    await artifacts.close();
    await pools.closeAll();
  });
  return app;
}
