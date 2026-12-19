import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { validateAsrHotkey } from "@datachat/shared";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import {
  ASR_MAX_AUDIO_BYTES,
  ASR_MODES,
  AsrError,
  DEFAULT_ASR_MODEL,
  isValidHttpUrl,
  resetAsrSettings,
  resolveAsrConfig,
  saveAsrSettings,
  testAsrConnection,
  toAdminAsrConfig,
  toPublicAsrConfig,
  transcribeAudio,
  type AsrWebSocketFactory,
} from "../services/asr.js";

export interface AsrRouteOptions {
  db: Db;
  config: AppConfig;
  fetchImpl?: typeof fetch;
  webSocketFactory?: AsrWebSocketFactory;
}

const putAdminAsrSchema = z
  .object({
    enabled: z.boolean().optional(),
    baseUrl: z.string().trim().max(500).nullable().optional(),
    apiKey: z.string().trim().max(500).nullable().optional(),
    model: z.string().trim().max(200).nullable().optional(),
    language: z.string().trim().max(32).nullable().optional(),
    prompt: z.string().trim().max(1000).nullable().optional(),
    hotkey: z.string().trim().max(64).nullable().optional(),
    mode: z.enum(ASR_MODES).nullable().optional(),
    streaming: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "至少修改一项语音识别设置" });

const testAdminAsrSchema = z
  .object({
    baseUrl: z.string().trim().max(500).optional(),
    apiKey: z.string().trim().max(500).optional(),
    useStoredKey: z.boolean().optional(),
    model: z.string().trim().max(200).optional(),
    mode: z.enum(ASR_MODES).optional(),
  })
  .strict();

function errorBody(code: string, message: string, details?: unknown) {
  return { error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

function mapUploadError(error: unknown): { status: number; code: string; message: string } | null {
  if (error instanceof AsrError) {
    return { status: error.statusCode, code: error.code, message: error.message };
  }
  const fastifyCode = (error as { code?: unknown } | null)?.code;
  if (fastifyCode === "FST_REQ_FILE_TOO_LARGE") {
    return {
      status: 413,
      code: "ASR_FILE_TOO_LARGE",
      message: `音频文件不能超过 ${Math.floor(ASR_MAX_AUDIO_BYTES / (1024 * 1024))} MB`,
    };
  }
  if (fastifyCode === "FST_INVALID_MULTIPART_CONTENT_TYPE") {
    return { status: 400, code: "VALIDATION", message: "请使用 multipart/form-data 上传音频" };
  }
  if (fastifyCode === "FST_FILES_LIMIT") {
    return { status: 400, code: "VALIDATION", message: "单次仅支持上传一个音频文件" };
  }
  return null;
}

async function readAudioPart(request: FastifyRequest): Promise<{
  buffer: Buffer;
  fileName: string;
  mimeType: string;
}> {
  if (!request.isMultipart()) {
    throw new AsrError("VALIDATION", "请使用 multipart/form-data 上传音频", 400);
  }
  let audio: { buffer: Buffer; fileName: string; mimeType: string } | null = null;
  for await (const part of request.parts()) {
    if (part.type !== "file") continue;
    if (!audio) {
      const buffer = await part.toBuffer();
      if (part.file.truncated || buffer.length > ASR_MAX_AUDIO_BYTES) {
        throw new AsrError(
          "ASR_FILE_TOO_LARGE",
          `音频文件不能超过 ${Math.floor(ASR_MAX_AUDIO_BYTES / (1024 * 1024))} MB`,
          413,
        );
      }
      audio = {
        buffer,
        fileName: part.filename || "recording.webm",
        mimeType: part.mimetype || "",
      };
    } else {
      part.file.resume();
      throw new AsrError("VALIDATION", "单次仅支持上传一个音频文件", 400);
    }
  }
  if (!audio) {
    throw new AsrError("ASR_EMPTY_AUDIO", "请上传音频文件", 400);
  }
  return audio;
}

export async function asrRoutes(app: FastifyInstance, opts: AsrRouteOptions): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;

  app.get("/api/asr/config", { preHandler: app.authenticate }, async () =>
    toPublicAsrConfig(opts.db, opts.config),
  );

  app.post(
    "/api/asr/transcribe",
    {
      preHandler: app.requirePermission("chat.use"),
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const resolved = resolveAsrConfig(opts.db, opts.config);
      if (!resolved.enabled || !resolved.configured) {
        return reply
          .code(503)
          .send(errorBody("ASR_NOT_CONFIGURED", "语音识别服务尚未启用或未配置"));
      }
      try {
        const audio = await readAudioPart(request);
        const result = await transcribeAudio({
          config: resolved,
          fileBuffer: audio.buffer,
          fileName: audio.fileName,
          mimeType: audio.mimeType,
          fetchImpl,
        });
        return result;
      } catch (error) {
        const mapped = mapUploadError(error);
        if (mapped) {
          return reply.code(mapped.status).send(errorBody(mapped.code, mapped.message));
        }
        throw error;
      }
    },
  );

  app.get(
    "/api/admin/asr",
    { preHandler: app.requirePermission("admin.settings") },
    async () => ({ asr: toAdminAsrConfig(opts.db, opts.config) }),
  );

  app.put(
    "/api/admin/asr",
    { preHandler: app.requirePermission("admin.settings") },
    async (request, reply) => {
      const parsed = putAdminAsrSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send(errorBody("VALIDATION", "参数不合法", parsed.error.flatten()));
      }
      const patch = parsed.data;
      if (typeof patch.baseUrl === "string" && patch.baseUrl && !isValidHttpUrl(patch.baseUrl)) {
        return reply
          .code(400)
          .send(errorBody("VALIDATION", "服务地址必须以 http:// 或 https:// 开头"));
      }
      if (typeof patch.hotkey === "string") {
        const checked = validateAsrHotkey(patch.hotkey);
        if (!checked.ok) {
          return reply.code(400).send(errorBody("VALIDATION", checked.message));
        }
        patch.hotkey = checked.canonical;
      }

      const current = resolveAsrConfig(opts.db, opts.config);
      const nextBaseUrl =
        "baseUrl" in patch
          ? patch.baseUrl
            ? patch.baseUrl
            : (opts.config.asrBaseUrl?.trim() ?? "")
          : current.baseUrl;
      const nextEnabled = patch.enabled ?? current.enabled;
      if (nextEnabled && !nextBaseUrl) {
        return reply
          .code(400)
          .send(errorBody("VALIDATION", "请先填写有效的语音识别服务地址"));
      }

      saveAsrSettings(opts.db, opts.config, patch);
      return { asr: toAdminAsrConfig(opts.db, opts.config) };
    },
  );

  app.post(
    "/api/admin/asr/reset",
    { preHandler: app.requirePermission("admin.settings") },
    async () => {
      resetAsrSettings(opts.db);
      return { asr: toAdminAsrConfig(opts.db, opts.config) };
    },
  );

  app.post(
    "/api/admin/asr/test",
    { preHandler: app.requirePermission("admin.settings") },
    async (request, reply) => {
      const parsed = testAdminAsrSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply
          .code(400)
          .send(errorBody("VALIDATION", "参数不合法", parsed.error.flatten()));
      }
      const current = resolveAsrConfig(opts.db, opts.config);
      const baseUrl = parsed.data.baseUrl?.trim() || current.baseUrl;
      const providedKey = parsed.data.apiKey?.trim() ?? "";
      const apiKey =
        providedKey || (parsed.data.useStoredKey === false ? "" : current.apiKey);
      const model = parsed.data.model?.trim() || current.model || DEFAULT_ASR_MODEL;
      const mode = parsed.data.mode ?? current.mode;

      try {
        return await testAsrConnection({
          baseUrl,
          apiKey,
          model,
          mode,
          fetchImpl,
          webSocketFactory: opts.webSocketFactory,
        });
      } catch (error) {
        if (error instanceof AsrError) {
          return reply.code(error.statusCode).send(errorBody(error.code, error.message));
        }
        throw error;
      }
    },
  );
}
