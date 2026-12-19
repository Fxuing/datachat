import { randomUUID } from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { hashPassword } from "../src/auth/password.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertUser } from "../src/db/repositories/users.js";
import { testConfig } from "./helpers/config.js";

let root: string;
let db: Db;
let adminCookie: string;
let aliceCookie: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-asr-rt-"));
  db = createDb(":memory:").db;
  migrateDb(db);
  const adminId = randomUUID();
  const aliceId = randomUUID();
  insertUser(db, {
    id: adminId,
    username: "root",
    passwordHash: await hashPassword("admin-pass-123"),
    role: "admin",
    createdAt: Date.now(),
  });
  insertUser(db, {
    id: aliceId,
    username: "alice",
    passwordHash: await hashPassword("alice-pass-123"),
    role: "user",
    createdAt: Date.now(),
  });
  const signer = createSessionSigner(testConfig.appSecret);
  adminCookie = await signer.sign({ sub: adminId, username: "root", role: "admin" });
  aliceCookie = await signer.sign({ sub: aliceId, username: "alice", role: "user" });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function config(overrides: Partial<typeof testConfig> = {}) {
  return {
    ...testConfig,
    dataDir: root,
    agentAuthPath: path.join(root, "agent", "auth.json"),
    ...overrides,
  };
}

async function startMockUpstreamVllm(options: { supportRealtime: boolean }) {
  const seenEvents: Array<Record<string, unknown>> = [];
  let seenAuthHeader: string | undefined;

  const server = http.createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen3-asr-1.7b" }] }));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (!options.supportRealtime || req.url !== "/v1/realtime") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    seenAuthHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: "session.created", id: "sess_1" }));
      ws.on("message", (raw) => {
        const event = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        seenEvents.push(event);
        if (event.type === "input_audio_buffer.commit" && event.final === false) {
          ws.send(JSON.stringify({ type: "transcription.delta", delta: "上月华东" }));
        }
        if (event.type === "input_audio_buffer.commit" && event.final === true) {
          ws.send(JSON.stringify({ type: "transcription.delta", delta: "区销售额" }));
          ws.send(JSON.stringify({ type: "transcription.done", text: "上月华东区销售额" }));
        }
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    seenEvents,
    getSeenAuthHeader: () => seenAuthHeader,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function expectUpgradeRejected(url: string, headers: Record<string, string>, expectedStatus: number) {
  return new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.on("open", () => {
      ws.close();
      reject(new Error(`expected HTTP ${expectedStatus} but socket opened`));
    });
    ws.on("unexpected-response", (_req, res) => {
      try {
        expect(res.statusCode).toBe(expectedStatus);
        resolve();
      } catch (err) {
        reject(err);
      }
    });
    ws.on("error", () => {
      // unexpected-response fires before/with error; ignore duplicate error event.
    });
  });
}

describe("asr realtime websocket proxy", () => {
  it("enforces auth, origin check, mode gate, and bridges PCM16 events end-to-end", async () => {
    const upstream = await startMockUpstreamVllm({ supportRealtime: true });
    const app = await buildApp({
      config: config({
        asrBaseUrl: upstream.baseUrl,
        asrModel: "qwen3-asr-1.7b",
        asrMode: "realtime",
      }),
      db,
      enableRateLimit: false,
    });

    try {
      const serverUrl = await app.listen({ port: 0, host: "127.0.0.1" });
      const wsUrl = serverUrl.replace(/^http:/, "ws:") + "/api/asr/realtime";

      // Rejects unauthenticated and cross-origin upgrades.
      await expectUpgradeRejected(wsUrl, {}, 401);
      await expectUpgradeRejected(
        wsUrl,
        { cookie: `dc_session=${aliceCookie}`, origin: "https://evil.example" },
        403,
      );

      // Admin connection test verifies both /models and /v1/realtime handshake.
      const testRes = await app.inject({
        method: "POST",
        url: "/api/admin/asr/test",
        cookies: { dc_session: adminCookie },
        payload: { mode: "realtime" },
      });
      expect(testRes.statusCode).toBe(200);
      expect(testRes.json()).toMatchObject({
        ok: true,
        modelFound: true,
        endpoint: upstream.baseUrl.replace(/^http:/, "ws:") + "/realtime",
      });

      // Full duplex relay with keyless upstream (no Authorization header sent).
      const received: Array<Record<string, unknown>> = [];
      await new Promise<void>((resolve, reject) => {
        const client = new WebSocket(wsUrl, {
          headers: {
            cookie: `dc_session=${aliceCookie}`,
            origin: serverUrl,
          },
        });
        client.on("message", (raw) => {
          const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
          received.push(msg);
          if (msg.type === "ready") {
            client.send(JSON.stringify({ type: "audio", audio: Buffer.alloc(320).toString("base64") }));
          } else if (msg.type === "delta" && msg.text === "上月华东") {
            client.send(JSON.stringify({ type: "commit" }));
          } else if (msg.type === "done") {
            resolve();
          }
        });
        client.on("error", reject);
      });

      expect(received).toEqual([
        { type: "ready" },
        { type: "delta", text: "上月华东" },
        { type: "delta", text: "区销售额" },
        { type: "done", text: "上月华东区销售额" },
      ]);
      expect(upstream.getSeenAuthHeader()).toBeUndefined();
      expect(upstream.seenEvents.map((e) => e.type)).toEqual([
        "session.update",
        "input_audio_buffer.append",
        "input_audio_buffer.commit",
        "input_audio_buffer.commit",
      ]);

      // Rejects upgrade with 503 when switched back to REST mode.
      await app.inject({
        method: "PUT",
        url: "/api/admin/asr",
        cookies: { dc_session: adminCookie },
        payload: { mode: "chunked" },
      });
      await expectUpgradeRejected(
        wsUrl,
        { cookie: `dc_session=${aliceCookie}`, origin: serverUrl },
        503,
      );
    } finally {
      await app.close();
      await upstream.close();
    }
  });

  it("reports a clear error when testing realtime mode against a REST-only upstream", async () => {
    const upstream = await startMockUpstreamVllm({ supportRealtime: false });
    const app = await buildApp({
      config: config({
        asrBaseUrl: upstream.baseUrl,
        asrModel: "qwen3-asr-1.7b",
      }),
      db,
      enableRateLimit: false,
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/admin/asr/test",
        cookies: { dc_session: adminCookie },
        payload: { mode: "realtime" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toContain("不支持 WebSocket 升级");
    } finally {
      await app.close();
      await upstream.close();
    }
  });
});
