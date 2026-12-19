import path from "node:path";
import WebSocket from "ws";
import { z } from "zod";
import { DEFAULT_ASR_HOTKEY, parseAsrHotkey, validateAsrHotkey } from "@datachat/shared";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import { deleteSetting, readSettingRows, upsertSetting } from "../db/repositories/settings.js";
import { decryptSecret, deriveSecretKey, encryptSecret } from "../agent/datasource/crypto.js";
import { maskApiKey } from "./llm-catalog.js";

export const DEFAULT_ASR_MODEL = "qwen3-asr-1.7b";
export const ASR_MAX_AUDIO_BYTES = 15 * 1024 * 1024;
export const ASR_DEFAULT_MAX_DURATION_SECONDS = 120;
export const ASR_DEFAULT_TIMEOUT_MS = 60_000;

export const ASR_MODES = ["batch", "chunked", "realtime"] as const;
export type AsrMode = (typeof ASR_MODES)[number];

export const ASR_SETTING_KEYS = [
  "asrEnabled",
  "asrBaseUrl",
  "asrApiKeyCipher",
  "asrModel",
  "asrLanguage",
  "asrPrompt",
  "asrHotkey",
  "asrStreaming",
  "asrMode",
] as const;

const EXTENSION_TO_MIME: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mp4": "audio/mp4",
  ".m4a": "audio/mp4",
  ".mpeg": "audio/mpeg",
  ".mpga": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".webm": "audio/webm",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

const MIME_TO_EXTENSION: Record<string, string> = {
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/m4a": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/ogg": ".ogg",
  "audio/opus": ".opus",
  "audio/webm": ".webm",
  "audio/flac": ".flac",
  "audio/x-flac": ".flac",
  "audio/aac": ".aac",
  "video/webm": ".webm",
  "video/mp4": ".mp4",
};

const boolSchema = z.boolean();
const nonEmptyStringSchema = z.string().trim().min(1);
const modeSchema = z.enum(ASR_MODES);

export class AsrError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 502,
  ) {
    super(message);
    this.name = "AsrError";
  }
}

export interface ResolvedAsrConfig {
  enabled: boolean;
  configured: boolean;
  baseUrl: string;
  apiKey: string;
  apiKeySource: "db" | "env" | "none";
  maskedKey: string;
  model: string;
  language: string;
  prompt: string;
  hotkey: string;
  mode: AsrMode;
  streaming: boolean;
  maxDurationSeconds: number;
  maxSizeBytes: number;
  timeoutMs: number;
}

export interface AdminAsrConfig {
  enabled: boolean;
  configured: boolean;
  baseUrl: string;
  hasApiKey: boolean;
  maskedKey: string;
  apiKeySource: "db" | "env" | "none";
  model: string;
  language: string;
  prompt: string;
  hotkey: string;
  mode: AsrMode;
  streaming: boolean;
  maxDurationSeconds: number;
  maxSizeBytes: number;
  timeoutMs: number;
}

export interface PublicAsrConfig {
  enabled: boolean;
  model: string | null;
  hotkey: string;
  mode: AsrMode;
  streaming: boolean;
  maxDurationSeconds: number;
  maxSizeBytes: number;
}

export interface AsrSettingsPatch {
  enabled?: boolean;
  baseUrl?: string | null;
  /** Omit or "" keeps the stored key; null removes the DB override. */
  apiKey?: string | null;
  model?: string | null;
  language?: string | null;
  prompt?: string | null;
  /** Canonical hotkey string (e.g. `"alt+v"`), `""` disables hotkey, `null` restores default/env. */
  hotkey?: string | null;
  /** Explicit transcription mode (`"batch"`, `"chunked"`, or `"realtime"`). */
  mode?: AsrMode | null;
  /** Backwards-compatible alias: `true` maps to `"chunked"`, `false` maps to `"batch"` when `mode` is omitted. */
  streaming?: boolean;
}

export interface AsrTranscriptionResult {
  text: string;
  language?: string;
  duration?: number;
}

export interface AsrTestResult {
  ok: true;
  models: string[];
  modelFound: boolean | null;
  endpoint: string;
}

function parseStored<T>(raw: string | undefined, schema: z.ZodType<T>): T | undefined {
  if (raw === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = schema.safeParse(parsed);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeAsrBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function resolveTranscriptionsUrl(baseUrl: string): string {
  const normalized = normalizeAsrBaseUrl(baseUrl);
  if (normalized.endsWith("/audio/transcriptions")) return normalized;
  return `${normalized}/audio/transcriptions`;
}

export function resolveAsrModelsUrl(baseUrl: string): string {
  const normalized = normalizeAsrBaseUrl(baseUrl);
  if (normalized.endsWith("/audio/transcriptions")) {
    return `${normalized.slice(0, -"/audio/transcriptions".length)}/models`;
  }
  if (normalized.endsWith("/realtime")) {
    return `${normalized.slice(0, -"/realtime".length)}/models`;
  }
  return `${normalized}/models`;
}

export function resolveRealtimeUrl(baseUrl: string): string {
  let normalized = normalizeAsrBaseUrl(baseUrl);
  if (normalized.endsWith("/audio/transcriptions")) {
    normalized = normalized.slice(0, -"/audio/transcriptions".length);
  }
  if (!normalized.endsWith("/realtime")) {
    normalized = `${normalized}/realtime`;
  }
  if (normalized.startsWith("https://")) {
    return `wss://${normalized.slice("https://".length)}`;
  }
  if (normalized.startsWith("http://")) {
    return `ws://${normalized.slice("http://".length)}`;
  }
  return normalized;
}

export type AsrWebSocketFactory = (url: string, headers: Record<string, string>) => WebSocket;

export function defaultAsrWebSocketFactory(
  url: string,
  headers: Record<string, string>,
): WebSocket {
  return new WebSocket(url, { headers });
}

function maskPlainKey(value: string): string {
  if (!value) return "";
  return value.length <= 8 ? "••••" : `${value.slice(0, 3)}••••${value.slice(-4)}`;
}

export function redactAsrSecret(text: string, secret: string): string {
  if (!secret || !text) return text;
  return text.split(secret).join("***");
}

function decryptStoredKey(cipher: string, appSecret: string): string {
  try {
    return decryptSecret(cipher, deriveSecretKey(appSecret));
  } catch {
    return "";
  }
}

export function resolveAsrConfig(db: Db, config: AppConfig): ResolvedAsrConfig {
  const rows = readSettingRows(db);
  const dbEnabled = parseStored(rows.get("asrEnabled"), boolSchema);
  const dbBaseUrl = parseStored(rows.get("asrBaseUrl"), nonEmptyStringSchema);
  const dbCipher = parseStored(rows.get("asrApiKeyCipher"), nonEmptyStringSchema);
  const dbModel = parseStored(rows.get("asrModel"), nonEmptyStringSchema);
  const dbLanguage = parseStored(rows.get("asrLanguage"), z.string().trim());
  const dbPrompt = parseStored(rows.get("asrPrompt"), z.string().trim());
  const dbHotkey = parseStored(rows.get("asrHotkey"), z.string().trim());
  const dbStreaming = parseStored(rows.get("asrStreaming"), boolSchema);
  const dbMode = parseStored(rows.get("asrMode"), modeSchema);

  const envBaseUrl = config.asrBaseUrl?.trim() ?? "";
  const rawBaseUrl = dbBaseUrl ?? envBaseUrl;
  const baseUrl = rawBaseUrl && isValidHttpUrl(rawBaseUrl) ? normalizeAsrBaseUrl(rawBaseUrl) : "";

  const dbApiKey = dbCipher ? decryptStoredKey(dbCipher, config.appSecret) : "";
  const envApiKey = config.asrApiKey?.trim() ?? "";
  const apiKey = dbApiKey || envApiKey;
  const apiKeySource: "db" | "env" | "none" = dbApiKey ? "db" : envApiKey ? "env" : "none";
  const maskedKey = dbApiKey && dbCipher ? maskApiKey(dbCipher, config.appSecret) : maskPlainKey(envApiKey);

  const model = dbModel || config.asrModel?.trim() || DEFAULT_ASR_MODEL;
  const language = dbLanguage !== undefined ? dbLanguage : (config.asrLanguage?.trim() ?? "");
  const prompt = dbPrompt !== undefined ? dbPrompt : (config.asrPrompt?.trim() ?? "");
  const rawHotkey =
    dbHotkey !== undefined
      ? dbHotkey
      : config.asrHotkey !== undefined
        ? config.asrHotkey
        : DEFAULT_ASR_HOTKEY;
  const parsedHotkey = parseAsrHotkey(rawHotkey);
  const hotkey = parsedHotkey ? parsedHotkey.canonical : "";
  const mode: AsrMode =
    dbMode ??
    config.asrMode ??
    (dbStreaming !== undefined
      ? dbStreaming
        ? "chunked"
        : "batch"
      : config.asrStreaming === false
        ? "batch"
        : "chunked");
  const streaming = mode === "chunked";

  const configured = Boolean(baseUrl && model);
  const enabled = dbEnabled ?? config.asrEnabled ?? configured;

  return {
    enabled,
    configured,
    baseUrl,
    apiKey,
    apiKeySource,
    maskedKey,
    model,
    language,
    prompt,
    hotkey,
    mode,
    streaming,
    maxDurationSeconds: config.asrMaxDurationSeconds ?? ASR_DEFAULT_MAX_DURATION_SECONDS,
    maxSizeBytes: ASR_MAX_AUDIO_BYTES,
    timeoutMs: config.asrTimeoutMs ?? ASR_DEFAULT_TIMEOUT_MS,
  };
}

export function toAdminAsrConfig(db: Db, config: AppConfig): AdminAsrConfig {
  const resolved = resolveAsrConfig(db, config);
  return {
    enabled: resolved.enabled,
    configured: resolved.configured,
    baseUrl: resolved.baseUrl,
    hasApiKey: resolved.apiKey.length > 0,
    maskedKey: resolved.maskedKey,
    apiKeySource: resolved.apiKeySource,
    model: resolved.model,
    language: resolved.language,
    prompt: resolved.prompt,
    hotkey: resolved.hotkey,
    mode: resolved.mode,
    streaming: resolved.streaming,
    maxDurationSeconds: resolved.maxDurationSeconds,
    maxSizeBytes: resolved.maxSizeBytes,
    timeoutMs: resolved.timeoutMs,
  };
}

export function toPublicAsrConfig(db: Db, config: AppConfig): PublicAsrConfig {
  const resolved = resolveAsrConfig(db, config);
  const active = resolved.enabled && resolved.configured;
  return {
    enabled: active,
    model: active ? resolved.model : null,
    hotkey: active ? resolved.hotkey : "",
    mode: active ? resolved.mode : "batch",
    streaming: active ? resolved.streaming : false,
    maxDurationSeconds: resolved.maxDurationSeconds,
    maxSizeBytes: resolved.maxSizeBytes,
  };
}

export function saveAsrSettings(db: Db, config: AppConfig, patch: AsrSettingsPatch): void {
  if ("enabled" in patch && patch.enabled !== undefined) {
    upsertSetting(db, "asrEnabled", JSON.stringify(patch.enabled));
  }
  if ("baseUrl" in patch) {
    const raw = patch.baseUrl?.trim() ?? "";
    if (!raw) {
      deleteSetting(db, "asrBaseUrl");
    } else {
      upsertSetting(db, "asrBaseUrl", JSON.stringify(normalizeAsrBaseUrl(raw)));
    }
  }
  if ("apiKey" in patch) {
    if (patch.apiKey === null) {
      deleteSetting(db, "asrApiKeyCipher");
    } else {
      const trimmed = patch.apiKey?.trim() ?? "";
      if (trimmed) {
        const cipher = encryptSecret(trimmed, deriveSecretKey(config.appSecret));
        upsertSetting(db, "asrApiKeyCipher", JSON.stringify(cipher));
      }
    }
  }
  if ("model" in patch) {
    const raw = patch.model?.trim() ?? "";
    if (!raw) {
      deleteSetting(db, "asrModel");
    } else {
      upsertSetting(db, "asrModel", JSON.stringify(raw));
    }
  }
  if ("language" in patch) {
    if (patch.language === null || patch.language === undefined) {
      deleteSetting(db, "asrLanguage");
    } else {
      upsertSetting(db, "asrLanguage", JSON.stringify(patch.language.trim()));
    }
  }
  if ("prompt" in patch) {
    if (patch.prompt === null || patch.prompt === undefined) {
      deleteSetting(db, "asrPrompt");
    } else {
      upsertSetting(db, "asrPrompt", JSON.stringify(patch.prompt.trim()));
    }
  }
  if ("hotkey" in patch) {
    if (patch.hotkey === null || patch.hotkey === undefined) {
      deleteSetting(db, "asrHotkey");
    } else {
      const checked = validateAsrHotkey(patch.hotkey);
      if (!checked.ok) {
        throw new AsrError("VALIDATION", checked.message, 400);
      }
      upsertSetting(db, "asrHotkey", JSON.stringify(checked.canonical));
    }
  }
  if ("mode" in patch) {
    if (patch.mode === null || patch.mode === undefined) {
      deleteSetting(db, "asrMode");
    } else {
      upsertSetting(db, "asrMode", JSON.stringify(patch.mode));
      upsertSetting(db, "asrStreaming", JSON.stringify(patch.mode === "chunked"));
    }
  } else if ("streaming" in patch && patch.streaming !== undefined) {
    const nextMode: AsrMode = patch.streaming ? "chunked" : "batch";
    upsertSetting(db, "asrMode", JSON.stringify(nextMode));
    upsertSetting(db, "asrStreaming", JSON.stringify(patch.streaming));
  }
}

export function resetAsrSettings(db: Db): void {
  for (const key of ASR_SETTING_KEYS) {
    deleteSetting(db, key);
  }
}

export function normalizeAudioUpload(
  fileName: string,
  mimeType: string,
): { safeFileName: string; mimeType: string } | null {
  const baseMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const rawExt = path.extname(fileName || "").toLowerCase();
  if (rawExt && EXTENSION_TO_MIME[rawExt]) {
    const resolvedMime =
      baseMime && MIME_TO_EXTENSION[baseMime] ? baseMime : EXTENSION_TO_MIME[rawExt]!;
    return {
      safeFileName: `recording${rawExt}`,
      mimeType: resolvedMime === "video/webm" ? "audio/webm" : resolvedMime === "video/mp4" ? "audio/mp4" : resolvedMime,
    };
  }
  const extFromMime = baseMime ? MIME_TO_EXTENSION[baseMime] : undefined;
  if (extFromMime) {
    const resolvedMime = EXTENSION_TO_MIME[extFromMime]!;
    return {
      safeFileName: `recording${extFromMime}`,
      mimeType: resolvedMime,
    };
  }
  return null;
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError";
}

function authHeader(apiKey: string): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {};
}

export async function transcribeAudio(input: {
  config: ResolvedAsrConfig;
  fileBuffer: Buffer;
  fileName: string;
  mimeType: string;
  fetchImpl?: typeof fetch;
}): Promise<AsrTranscriptionResult> {
  const { config, fileBuffer } = input;
  if (!config.enabled || !config.configured) {
    throw new AsrError("ASR_NOT_CONFIGURED", "语音识别服务尚未启用或未配置", 503);
  }
  if (fileBuffer.length === 0) {
    throw new AsrError("ASR_EMPTY_AUDIO", "录音内容为空，请重新录制", 400);
  }
  if (fileBuffer.length > config.maxSizeBytes) {
    throw new AsrError(
      "ASR_FILE_TOO_LARGE",
      `音频文件不能超过 ${Math.floor(config.maxSizeBytes / (1024 * 1024))} MB`,
      413,
    );
  }
  const audioMeta = normalizeAudioUpload(input.fileName, input.mimeType);
  if (!audioMeta) {
    throw new AsrError(
      "ASR_UNSUPPORTED_FORMAT",
      "不支持的音频格式，请使用 WAV、WebM、MP3、M4A、OGG 或 FLAC",
      400,
    );
  }

  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(fileBuffer)], { type: audioMeta.mimeType }),
    audioMeta.safeFileName,
  );
  form.append("model", config.model);
  form.append("response_format", "json");
  if (config.language) form.append("language", config.language);
  if (config.prompt) form.append("prompt", config.prompt);

  const url = resolveTranscriptionsUrl(config.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        accept: "application/json, text/plain;q=0.9",
        ...authHeader(config.apiKey),
      },
      body: form,
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new AsrError("ASR_TIMEOUT", "语音识别超时，请缩短录音或稍后重试", 504);
    }
    throw new AsrError("ASR_UPSTREAM_UNREACHABLE", "无法连接语音识别服务，请检查服务地址", 502);
  }

  const rawBody = await response.text().catch(() => "");
  if (!response.ok) {
    const snippet = redactAsrSecret(rawBody.trim().slice(0, 300), config.apiKey);
    throw new AsrError(
      "ASR_UPSTREAM_ERROR",
      `语音识别服务返回 ${response.status}${snippet ? `：${snippet}` : ""}`,
      502,
    );
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  const trimmedBody = rawBody.trim();
  if (!trimmedBody) {
    return { text: "" };
  }

  if (contentType.includes("json") || trimmedBody.startsWith("{")) {
    try {
      const payload = JSON.parse(trimmedBody) as Record<string, unknown>;
      if (typeof payload.text === "string") {
        const result: AsrTranscriptionResult = { text: payload.text.trim() };
        if (typeof payload.language === "string" && payload.language.trim()) {
          result.language = payload.language.trim();
        }
        if (typeof payload.duration === "number" && Number.isFinite(payload.duration)) {
          result.duration = payload.duration;
        }
        return result;
      }
    } catch {
      throw new AsrError("ASR_INVALID_RESPONSE", "语音识别服务返回了无效的 JSON 响应", 502);
    }
    throw new AsrError("ASR_INVALID_RESPONSE", "语音识别服务响应缺少 text 字段", 502);
  }

  if (/^<!doctype\s+html|^<html/i.test(trimmedBody)) {
    throw new AsrError("ASR_INVALID_RESPONSE", "语音识别服务返回了异常的 HTML 页面", 502);
  }

  return { text: trimmedBody };
}

async function probeRealtimeHandshake(input: {
  endpoint: string;
  apiKey: string;
  timeoutMs: number;
  webSocketFactory: AsrWebSocketFactory;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let ws: WebSocket;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // Ignore teardown errors during probe.
      }
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => {
      finish(new AsrError("ASR_TEST_FAILED", "连接 /v1/realtime WebSocket 超时", 400));
    }, input.timeoutMs);

    try {
      ws = input.webSocketFactory(input.endpoint, authHeader(input.apiKey));
    } catch {
      clearTimeout(timer);
      reject(new AsrError("ASR_TEST_FAILED", "无法建立 /v1/realtime WebSocket 连接", 400));
      return;
    }

    ws.on("message", (raw) => {
      try {
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        const parsed = JSON.parse(text) as { type?: unknown };
        if (parsed.type === "session.created") {
          finish();
          return;
        }
        if (parsed.type === "error") {
          const safe = redactAsrSecret(text.slice(0, 200), input.apiKey);
          finish(new AsrError("ASR_TEST_FAILED", `上游 Realtime 返回错误：${safe}`, 400));
        }
      } catch {
        // Wait for valid JSON event or timeout.
      }
    });
    ws.on("unexpected-response", (_req, res) => {
      finish(
        new AsrError(
          "ASR_TEST_FAILED",
          `上游 /v1/realtime 不支持 WebSocket 升级（HTTP ${res.statusCode ?? "unknown"}），如使用托管服务请切换为「分片预览」`,
          400,
        ),
      );
    });
    ws.on("error", (err) => {
      const safe = redactAsrSecret(err.message.slice(0, 200), input.apiKey);
      finish(
        new AsrError(
          "ASR_TEST_FAILED",
          `无法连接 /v1/realtime WebSocket${safe ? `：${safe}` : ""}`,
          400,
        ),
      );
    });
    ws.on("close", () => {
      if (!settled) {
        finish(new AsrError("ASR_TEST_FAILED", "上游 /v1/realtime 在会话就绪前关闭了连接", 400));
      }
    });
  });
}

export async function testAsrConnection(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  mode?: AsrMode;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  webSocketFactory?: AsrWebSocketFactory;
}): Promise<AsrTestResult> {
  const baseUrl = normalizeAsrBaseUrl(input.baseUrl);
  if (!baseUrl || !isValidHttpUrl(baseUrl)) {
    throw new AsrError("VALIDATION", "请填写以 http:// 或 https:// 开头的服务地址", 400);
  }
  const modelsUrl = resolveAsrModelsUrl(baseUrl);
  const endpoint =
    input.mode === "realtime" ? resolveRealtimeUrl(baseUrl) : resolveTranscriptionsUrl(baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchImpl(modelsUrl, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...authHeader(input.apiKey),
      },
      signal: AbortSignal.timeout(input.timeoutMs ?? 15_000),
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new AsrError("ASR_TEST_FAILED", "连接语音识别服务超时", 400);
    }
    throw new AsrError("ASR_TEST_FAILED", "无法连接语音识别服务，请检查服务地址和网络", 400);
  }

  if (!response.ok) {
    const body = redactAsrSecret(
      (await response.text().catch(() => "")).trim().slice(0, 300),
      input.apiKey,
    );
    throw new AsrError(
      "ASR_TEST_FAILED",
      `上游 /models 返回 ${response.status}${body ? `：${body}` : ""}`,
      400,
    );
  }

  let models: string[] = [];
  try {
    const payload = (await response.json()) as { data?: unknown };
    if (Array.isArray(payload?.data)) {
      models = payload.data
        .map((entry) =>
          entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
            ? (entry as { id: string }).id.trim()
            : "",
        )
        .filter(Boolean);
    }
  } catch {
    throw new AsrError("ASR_TEST_FAILED", "上游 /models 返回了无效的 JSON 响应", 400);
  }

  if (input.mode === "realtime") {
    await probeRealtimeHandshake({
      endpoint,
      apiKey: input.apiKey,
      timeoutMs: Math.min(input.timeoutMs ?? 15_000, 5_000),
      webSocketFactory: input.webSocketFactory ?? defaultAsrWebSocketFactory,
    });
  }

  const targetModel = input.model.trim();
  const modelFound = models.length > 0 && targetModel ? models.includes(targetModel) : null;

  return {
    ok: true,
    models,
    modelFound,
    endpoint,
  };
}
