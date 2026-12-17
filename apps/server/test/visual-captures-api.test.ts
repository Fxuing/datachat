import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { hashPassword } from "../src/auth/password.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { replaceGrants } from "../src/db/repositories/grants.js";
import { listRunEventsAfter } from "../src/db/repositories/run-events.js";
import { createRun } from "../src/db/repositories/runs.js";
import { insertUser } from "../src/db/repositories/users.js";
import { RunEventBus } from "../src/agent/event-bus.js";
import type { RuntimeManager } from "../src/agent/runtime.js";
import { testConfig } from "./helpers/config.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

let root: string;
let db: Db;
let userId: string;
let otherUserId: string;
let conversationId: string;
let cookie: string;
let otherCookie: string;
let bus: RunEventBus;
let submitVisualCapture: ReturnType<typeof vi.fn>;
let attachVisualCaptureClient: ReturnType<typeof vi.fn>;
let getPendingVisualCaptures: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-visual-api-"));
  const handle = createDb(":memory:");
  db = handle.db;
  migrateDb(db);

  userId = randomUUID();
  otherUserId = randomUUID();
  insertUser(db, {
    id: userId,
    username: "alice",
    passwordHash: await hashPassword("alice-pass-123"),
    role: "user",
    createdAt: Date.now(),
  });
  insertUser(db, {
    id: otherUserId,
    username: "bob",
    passwordHash: await hashPassword("bob-pass-123"),
    role: "user",
    createdAt: Date.now(),
  });
  cookie = await createSessionSigner(testConfig.appSecret).sign({
    sub: userId,
    username: "alice",
    role: "user",
  });
  otherCookie = await createSessionSigner(testConfig.appSecret).sign({
    sub: otherUserId,
    username: "bob",
    role: "user",
  });

  const datasourceId = randomUUID();
  insertDatasource(db, {
    id: datasourceId,
    name: "demo",
    type: "mysql",
    host: "127.0.0.1",
    port: 3306,
    database: "demo",
    username: "demo",
    passwordCipher: "cipher",
    createdBy: userId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  replaceGrants(db, datasourceId, [userId]);
  conversationId = createConversation(db, { userId, datasourceId }).id;

  bus = new RunEventBus();
  submitVisualCapture = vi.fn(() => ({ accepted: true }));
  attachVisualCaptureClient = vi.fn(() => vi.fn());
  getPendingVisualCaptures = vi.fn(() => []);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function makeApp() {
  const runtime = {
    bus,
    abort: vi.fn(() => true),
    remove: vi.fn(async () => undefined),
    shutdown: vi.fn(async () => undefined),
    getOrCreate: vi.fn(() => ({ enqueue: () => 1 })),
    submitVisualCapture,
    attachVisualCaptureClient,
    getPendingVisualCaptures,
  };
  return buildApp({
    config: {
      ...testConfig,
      dataDir: root,
      agentAuthPath: path.join(root, "agent", "auth.json"),
    },
    db,
    enableRateLimit: false,
    agentRuntime: runtime as unknown as RuntimeManager,
  });
}

describe("visual capture HTTP & SSE routes", () => {
  it("accepts valid base64 PNG uploads from run owner and rejects cross-user or spoofed images", async () => {
    const runId = createRun(db, { conversationId, userId }).id;
    const app = await makeApp();
    try {
      const okRes = await app.inject({
        method: "POST",
        url: `/api/runs/${runId}/visual-captures/req-1`,
        cookies: { dc_session: cookie },
        payload: {
          ok: true,
          mimeType: "image/png",
          dataBase64: TINY_PNG.toString("base64"),
          width: 720,
          height: 360,
          source: "offscreen",
        },
      });
      expect(okRes.statusCode).toBe(204);
      expect(submitVisualCapture).toHaveBeenCalledWith(
        conversationId,
        runId,
        "req-1",
        expect.objectContaining({
          ok: true,
          mimeType: "image/png",
          width: 720,
          height: 360,
          source: "offscreen",
        }),
      );

      const spoofedRes = await app.inject({
        method: "POST",
        url: `/api/runs/${runId}/visual-captures/req-2`,
        cookies: { dc_session: cookie },
        payload: {
          ok: true,
          mimeType: "image/png",
          dataBase64: Buffer.from("not-really-a-png").toString("base64"),
        },
      });
      expect(spoofedRes.statusCode).toBe(400);
      expect(spoofedRes.json()).toMatchObject({ error: { code: "INVALID_IMAGE" } });

      const crossUserRes = await app.inject({
        method: "POST",
        url: `/api/runs/${runId}/visual-captures/req-1`,
        cookies: { dc_session: otherCookie },
        payload: {
          ok: false,
          code: "CAPTURE_FAILED",
        },
      });
      expect(crossUserRes.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("streams pending & live ephemeral visual_capture_request frames without writing run_events", async () => {
    const runId = createRun(db, { conversationId, userId }).id;
    const pendingPayload = {
      requestId: "req-pending",
      toolCallId: "call-1",
      target: { kind: "mermaid", source: "graph TD; A-->B;" },
    };
    const detach = vi.fn();
    attachVisualCaptureClient.mockReturnValue(detach);
    getPendingVisualCaptures.mockReturnValue([pendingPayload]);

    const app = await makeApp();
    try {
      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      const controller = new AbortController();
      const response = await fetch(`${address}/api/runs/${runId}/stream`, {
        headers: { cookie: `dc_session=${cookie}` },
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      expect(attachVisualCaptureClient).toHaveBeenCalledWith(conversationId);

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let collected = "";

      const readUntil = async (needle: string) => {
        for (let i = 0; i < 20 && !collected.includes(needle); i++) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) collected += decoder.decode(value, { stream: true });
        }
      };

      await readUntil("req-pending");
      expect(collected).toContain("event: visual_capture_request");
      expect(collected).not.toContain("id: 0");

      bus.publish({
        runId,
        conversationId,
        seq: 0,
        createdAt: Date.now(),
        ephemeral: true,
        event: {
          type: "visual_capture_request",
          payload: {
            requestId: "req-live",
            toolCallId: "call-2",
            target: { kind: "custom", renderer: "mapbox" },
          },
        },
      });

      await readUntil("req-live");
      expect(collected).toContain("req-live");

      controller.abort();
      await reader.cancel().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(detach).toHaveBeenCalled();
      expect(listRunEventsAfter(db, runId, 0)).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
