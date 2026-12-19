import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyInstance } from "fastify";
import WebSocket, { WebSocketServer } from "ws";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import { resolveUserAccess } from "../auth/access.js";
import { SESSION_COOKIE } from "../auth/guard.js";
import type { SessionSigner } from "../auth/jwt.js";
import { findUserById } from "../db/repositories/users.js";
import {
  defaultAsrWebSocketFactory,
  redactAsrSecret,
  resolveAsrConfig,
  resolveRealtimeUrl,
  type AsrWebSocketFactory,
} from "../services/asr.js";

const REALTIME_PATH = "/api/asr/realtime";
const MAX_PENDING_AUDIO_CHUNKS = 128;
const MAX_AUDIO_CHUNK_CHARS = 512 * 1024;
const UPSTREAM_CONNECT_TIMEOUT_MS = 10_000;

export interface AsrRealtimeProxyOptions {
  app: FastifyInstance;
  db: Db;
  config: AppConfig;
  signer: SessionSigner;
  isAllowedOrigin: (req: IncomingMessage) => boolean;
  webSocketFactory?: AsrWebSocketFactory;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      out[key] = rawValue;
    }
  }
  return out;
}

function rejectUpgrade(socket: Duplex, statusCode: number, message: string): void {
  const body = JSON.stringify({ error: { code: `HTTP_${statusCode}`, message } });
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${message}\r\n` +
        `Content-Type: application/json\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        `Connection: close\r\n\r\n${body}`,
    );
  } catch {
    // Socket may already be closed.
  }
  socket.destroy();
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function extractUpstreamErrorMessage(raw: Record<string, unknown>, apiKey: string): string {
  const nested = raw.error;
  const candidate =
    nested && typeof nested === "object" && typeof (nested as { message?: unknown }).message === "string"
      ? (nested as { message: string }).message
      : typeof raw.message === "string"
        ? raw.message
        : "语音实时识别服务返回错误";
  return redactAsrSecret(candidate.slice(0, 300), apiKey);
}

/**
 * Registers an authenticated `/api/asr/realtime` WebSocket proxy that relays PCM16 16 kHz mono
 * frames to an OpenAI/vLLM-compatible `/v1/realtime` endpoint without exposing baseUrl or API keys.
 */
export function registerAsrRealtimeProxy(opts: AsrRealtimeProxyOptions): void {
  const { app, db, config, signer, isAllowedOrigin } = opts;
  const webSocketFactory = opts.webSocketFactory ?? defaultAsrWebSocketFactory;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let pathname = "";
    try {
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      return;
    }
    if (pathname !== REALTIME_PATH) return;

    void (async () => {
      if (!isAllowedOrigin(req)) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }

      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (!token) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }

      const payload = await signer.verify(token);
      if (!payload) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }

      const user = findUserById(db, payload.sub);
      if (!user || user.status !== "active" || (payload.tv ?? 0) !== user.tokenVersion) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }

      const access = resolveUserAccess(db, user);
      if (!access.permissions.has("chat.use")) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }

      const resolved = resolveAsrConfig(db, config);
      if (!resolved.enabled || !resolved.configured || resolved.mode !== "realtime") {
        rejectUpgrade(socket, 503, "Service Unavailable");
        return;
      }

      wss.handleUpgrade(req, socket, head, (clientWs) => {
        bridgeRealtimeSession({ clientWs, resolved, webSocketFactory });
      });
    })().catch(() => {
      rejectUpgrade(socket, 500, "Internal Server Error");
    });
  };

  app.server.on("upgrade", handleUpgrade);
  app.addHook("onClose", async () => {
    app.server.off("upgrade", handleUpgrade);
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });
}

function bridgeRealtimeSession(input: {
  clientWs: WebSocket;
  resolved: ReturnType<typeof resolveAsrConfig>;
  webSocketFactory: AsrWebSocketFactory;
}): void {
  const { clientWs, resolved, webSocketFactory } = input;
  const endpoint = resolveRealtimeUrl(resolved.baseUrl);
  const headers: Record<string, string> = resolved.apiKey
    ? { authorization: `Bearer ${resolved.apiKey}` }
    : {};

  let upstreamWs: WebSocket;
  let closed = false;
  let upstreamReady = false;
  let startedDecoding = false;
  let finalCommitted = false;
  let accumulatedText = "";
  let totalAudioBytes = 0;
  const pendingAudio: string[] = [];

  const closeBoth = (code = 1000) => {
    if (closed) return;
    closed = true;
    clearTimeout(connectTimer);
    clearTimeout(sessionTimer);
    try {
      if (upstreamWs && upstreamWs.readyState !== WebSocket.CLOSED) {
        upstreamWs.close();
      }
    } catch {
      // Ignore upstream teardown errors.
    }
    try {
      if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
        clientWs.close(code);
      }
    } catch {
      // Ignore client teardown errors.
    }
  };

  const fail = (code: string, message: string) => {
    sendJson(clientWs, { type: "error", code, message });
    closeBoth(1011);
  };

  const connectTimer = setTimeout(() => {
    if (!upstreamReady) {
      fail("ASR_TIMEOUT", "连接语音实时识别服务超时");
    }
  }, UPSTREAM_CONNECT_TIMEOUT_MS);

  const sessionTimer = setTimeout(() => {
    fail("ASR_TIMEOUT", "语音实时识别会话超时");
  }, (resolved.maxDurationSeconds + 15) * 1000);

  const forwardAudioChunk = (base64Audio: string) => {
    const approxBytes = Math.floor((base64Audio.length * 3) / 4);
    totalAudioBytes += approxBytes;
    if (totalAudioBytes > resolved.maxSizeBytes) {
      fail("ASR_FILE_TOO_LARGE", "录音音频超过大小上限");
      return;
    }
    sendJson(upstreamWs, { type: "input_audio_buffer.append", audio: base64Audio });
    // vLLM starts incremental decoding on the first non-final commit after audio arrives.
    if (!startedDecoding) {
      startedDecoding = true;
      sendJson(upstreamWs, { type: "input_audio_buffer.commit", final: false });
    }
  };

  try {
    upstreamWs = webSocketFactory(endpoint, headers);
  } catch {
    fail("ASR_UPSTREAM_UNREACHABLE", "无法连接语音实时识别服务");
    return;
  }

  upstreamWs.on("message", (raw) => {
    if (closed) return;
    let event: Record<string, unknown>;
    try {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      event = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    const eventType = typeof event.type === "string" ? event.type : "";
    if (eventType === "session.created") {
      clearTimeout(connectTimer);
      upstreamReady = true;
      sendJson(upstreamWs, { type: "session.update", model: resolved.model });
      sendJson(clientWs, { type: "ready" });
      while (pendingAudio.length > 0 && !closed) {
        forwardAudioChunk(pendingAudio.shift()!);
      }
      if (finalCommitted && !closed) {
        sendJson(upstreamWs, { type: "input_audio_buffer.commit", final: true });
      }
      return;
    }
    if (eventType === "transcription.delta" || eventType === "response.audio_transcript.delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      if (delta) {
        accumulatedText += delta;
        sendJson(clientWs, { type: "delta", text: delta });
      }
      return;
    }
    if (eventType === "transcription.done" || eventType === "response.audio_transcript.done") {
      const doneText =
        typeof event.text === "string"
          ? event.text
          : typeof event.transcript === "string"
            ? event.transcript
            : accumulatedText;
      sendJson(clientWs, { type: "done", text: (doneText || accumulatedText).trim() });
      closeBoth(1000);
      return;
    }
    if (eventType === "error") {
      fail("ASR_REALTIME_ERROR", extractUpstreamErrorMessage(event, resolved.apiKey));
    }
  });

  upstreamWs.on("unexpected-response", (_req, res) => {
    fail(
      "ASR_REALTIME_UNSUPPORTED",
      `上游 /v1/realtime 不支持 WebSocket（HTTP ${res.statusCode ?? "unknown"}）`,
    );
  });

  upstreamWs.on("error", (err) => {
    if (closed) return;
    const safe = redactAsrSecret(err.message.slice(0, 200), resolved.apiKey);
    fail(
      "ASR_UPSTREAM_UNREACHABLE",
      `无法连接语音实时识别服务${safe ? `：${safe}` : ""}`,
    );
  });

  upstreamWs.on("close", () => {
    if (closed) return;
    if (finalCommitted && accumulatedText.trim()) {
      sendJson(clientWs, { type: "done", text: accumulatedText.trim() });
      closeBoth(1000);
      return;
    }
    fail("ASR_UPSTREAM_CLOSED", "语音实时识别连接意外断开");
  });

  clientWs.on("message", (raw) => {
    if (closed) return;
    let msg: Record<string, unknown>;
    try {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    const msgType = typeof msg.type === "string" ? msg.type : "";
    if (msgType === "audio") {
      if (finalCommitted) return;
      const audio = typeof msg.audio === "string" ? msg.audio : "";
      if (!audio || audio.length > MAX_AUDIO_CHUNK_CHARS) return;
      if (upstreamReady) {
        forwardAudioChunk(audio);
      } else if (pendingAudio.length < MAX_PENDING_AUDIO_CHUNKS) {
        pendingAudio.push(audio);
      }
      return;
    }
    if (msgType === "commit") {
      if (finalCommitted) return;
      finalCommitted = true;
      if (upstreamReady) {
        sendJson(upstreamWs, { type: "input_audio_buffer.commit", final: true });
      }
      return;
    }
    if (msgType === "cancel") {
      closeBoth(1000);
    }
  });

  clientWs.on("close", () => closeBoth(1000));
  clientWs.on("error", () => closeBoth(1011));
}
