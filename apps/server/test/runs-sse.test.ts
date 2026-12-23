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
import { createRole, setUserRoles } from "../src/db/repositories/roles.js";
import { appendRunEvent } from "../src/db/repositories/run-events.js";
import { createRun, findRun, markRun } from "../src/db/repositories/runs.js";
import { insertUser } from "../src/db/repositories/users.js";
import { RunEventBus } from "../src/agent/event-bus.js";
import type { RuntimeManager } from "../src/agent/runtime.js";
import { testConfig } from "./helpers/config.js";

let root: string;
let db: Db;
let userId: string;
let conversationId: string;
let cookie: string;
let runtime: {
  bus: RunEventBus;
  abort: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  shutdown: ReturnType<typeof vi.fn>;
  getOrCreate: ReturnType<typeof vi.fn>;
};

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-runs-sse-"));
  const handle = createDb(":memory:");
  db = handle.db;
  migrateDb(db);
  userId = randomUUID();
  insertUser(db, {
    id: userId,
    username: "alice",
    passwordHash: await hashPassword("alice-pass-123"),
    role: "user",
    createdAt: Date.now(),
  });
  cookie = await createSessionSigner(testConfig.appSecret).sign({
    sub: userId,
    username: "alice",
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

  runtime = {
    bus: new RunEventBus(),
    abort: vi.fn(() => true),
    remove: vi.fn(async () => undefined),
    shutdown: vi.fn(async () => undefined),
    getOrCreate: vi.fn(() => ({ enqueue: () => 1 })),
  };
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function makeApp() {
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

function createTestRun(): string {
  return createRun(db, { conversationId, userId }).id;
}

function append(runId: string, type: string, payload: unknown): void {
  appendRunEvent(db, { runId, conversationId, type, payload });
}

describe("run routes", () => {
  it("replays persisted events after Last-Event-ID and then closes", async () => {
    const runId = createTestRun();
    append(runId, "run_start", { startedAt: 1 });
    append(runId, "text_delta", { text: "你好" });
    append(runId, "run_end", { status: "ok" });
    markRun(db, runId, { status: "ok", endedAt: Date.now() });

    const app = await makeApp();
    try {
      const response = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/stream`,
        headers: { "last-event-id": "1" },
        cookies: { dc_session: cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/event-stream");
      const body = response.body;
      expect(body).not.toContain("id: 1\n");
      expect(body).toContain("id: 2\nevent: text_delta\ndata: {\"text\":\"你好\"}\n\n");
      expect(body).toContain("id: 3\nevent: run_end\ndata: {\"status\":\"ok\"}\n\n");
    } finally {
      await app.close();
    }
  });

  it("streams live bus events and does not abort the run when the client closes", async () => {
    const runId = createTestRun();
    const app = await makeApp();
    try {
      const pending = app.inject({
        method: "GET",
        url: `/api/runs/${runId}/stream`,
        cookies: { dc_session: cookie },
      });

      await vi.waitFor(() => expect(runtime.bus.listenerCount(conversationId)).toBe(1));
      runtime.bus.publish({
        runId,
        conversationId,
        seq: 1,
        createdAt: Date.now(),
        event: { type: "run_end", payload: { status: "aborted" } },
      });

      const response = await pending;
      expect(response.body).toContain(
        "id: 1\nevent: run_end\ndata: {\"status\":\"aborted\"}\n\n",
      );
      expect(runtime.abort).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("dedupes a replayed event that arrives on the bus while history is loading", async () => {
    const runId = createTestRun();
    append(runId, "run_start", { startedAt: 1 });
    markRun(db, runId, { status: "running" });

    const app = await makeApp();
    try {
      const pending = app.inject({
        method: "GET",
        url: `/api/runs/${runId}/stream?after=0`,
        cookies: { dc_session: cookie },
      });
      await vi.waitFor(() => expect(runtime.bus.listenerCount(conversationId)).toBe(1));

      runtime.bus.publish({
        runId,
        conversationId,
        seq: 1,
        createdAt: Date.now(),
        event: { type: "run_start", payload: { startedAt: 1 } },
      });
      runtime.bus.publish({
        runId,
        conversationId,
        seq: 2,
        createdAt: Date.now(),
        event: { type: "run_end", payload: { status: "ok" } },
      });

      const response = await pending;
      expect(response.body.split("id: 1\n")).toHaveLength(2);
      expect(response.body).toContain("id: 2\nevent: run_end");
    } finally {
      await app.close();
    }
  });

  it("returns run status and aborts through the runtime", async () => {
    const runId = createTestRun();
    markRun(db, runId, {
      status: "running",
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
    });
    const app = await makeApp();
    try {
      const detail = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}`,
        cookies: { dc_session: cookie },
      });
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toEqual({
        id: runId,
        status: "running",
        usage: { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 },
        error: null,
      });

      const abort = await app.inject({
        method: "POST",
        url: `/api/runs/${runId}/abort`,
        cookies: { dc_session: cookie },
      });
      expect(abort.statusCode).toBe(204);
      expect(runtime.abort).toHaveBeenCalledWith(conversationId, runId);
    } finally {
      await app.close();
    }
  });

  it("persists and publishes an aborted run_end when no runtime owns the run", async () => {
    const runId = createTestRun();
    runtime.abort.mockReturnValue(false);
    const busEvents: Array<{ type: string; payload: unknown }> = [];
    runtime.bus.subscribe(conversationId, (event) => {
      if (event.runId === runId) busEvents.push(event.event);
    });
    const app = await makeApp();
    try {
      const abort = await app.inject({
        method: "POST",
        url: `/api/runs/${runId}/abort`,
        cookies: { dc_session: cookie },
      });
      expect(abort.statusCode).toBe(204);
      expect(findRun(db, runId)?.status).toBe("aborted");
      expect(busEvents.at(-1)).toEqual({ type: "run_end", payload: { status: "aborted" } });

      // A client that subscribes after the abort must still see the terminal event.
      const stream = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/stream`,
        cookies: { dc_session: cookie },
      });
      expect(stream.body).toContain(
        "event: run_end\ndata: {\"status\":\"aborted\"}\n\n",
      );
    } finally {
      await app.close();
    }
  });

  it("emits a synthetic terminal run_end when a finished run never stored one", async () => {
    const runId = createTestRun();
    append(runId, "run_start", { startedAt: 1 });
    markRun(db, runId, { status: "error", error: "boom", endedAt: Date.now() });

    const app = await makeApp();
    try {
      const response = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/stream`,
        cookies: { dc_session: cookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(
        "event: run_end\ndata: {\"status\":\"error\",\"error\":\"boom\"}\n\n",
      );
    } finally {
      await app.close();
    }
  });

  it("requires ownership and authentication", async () => {
    const runId = createTestRun();
    const app = await makeApp();
    try {
      const noCookie = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}`,
      });
      expect(noCookie.statusCode).toBe(401);

      const otherUser = randomUUID();
      insertUser(db, {
        id: otherUser,
        username: "bob",
        passwordHash: await hashPassword("bob-pass-123"),
        role: "user",
        createdAt: Date.now(),
      });
      const otherCookie = await createSessionSigner(testConfig.appSecret).sign({
        sub: otherUser,
        username: "bob",
        role: "user",
      });
      const forbidden = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/stream`,
        cookies: { dc_session: otherCookie },
      });
      expect(forbidden.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
  it("stores one feedback rating per user and returns it with history", async () => {
    const runId = createTestRun();
    append(runId, "user_message", { content: "统计一下" });
    append(runId, "assistant_message", { content: "共 3 行。" });
    append(runId, "run_end", { status: "ok" });
    markRun(db, runId, { status: "ok", startedAt: 100, endedAt: 2_600 });

    const app = await makeApp();
    try {
      const put = await app.inject({
        method: "PUT",
        url: `/api/runs/${runId}/feedback`,
        cookies: { dc_session: cookie },
        payload: { rating: 1, comment: "很有用" },
      });
      expect(put.statusCode).toBe(204);

      const history = await app.inject({
        method: "GET",
        url: `/api/conversations/${conversationId}`,
        cookies: { dc_session: cookie },
      });
      expect(history.statusCode).toBe(200);
      const message = history.json().messages[0];
      expect(message.feedback).toEqual({ rating: 1, comment: "很有用" });
      expect(message.durationMs).toBe(2_500);

      const putAgain = await app.inject({
        method: "PUT",
        url: `/api/runs/${runId}/feedback`,
        cookies: { dc_session: cookie },
        payload: { rating: -1 },
      });
      expect(putAgain.statusCode).toBe(204);
      const updated = await app.inject({
        method: "GET",
        url: `/api/conversations/${conversationId}`,
        cookies: { dc_session: cookie },
      });
      expect(updated.json().messages[0].feedback).toEqual({ rating: -1, comment: null });

      const remove = await app.inject({
        method: "DELETE",
        url: `/api/runs/${runId}/feedback`,
        cookies: { dc_session: cookie },
      });
      expect(remove.statusCode).toBe(204);
      const cleared = await app.inject({
        method: "GET",
        url: `/api/conversations/${conversationId}`,
        cookies: { dc_session: cookie },
      });
      expect(cleared.json().messages[0].feedback).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("rejects invalid feedback payloads", async () => {
    const runId = createTestRun();
    const app = await makeApp();
    try {
      const response = await app.inject({
        method: "PUT",
        url: `/api/runs/${runId}/feedback`,
        cookies: { dc_session: cookie },
        payload: { rating: 5 },
      });
      expect(response.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("polls run events incrementally with pagination and no-store caching", async () => {
    const runId = createTestRun();
    append(runId, "run_start", { startedAt: 1 });
    append(runId, "text_delta", { text: "a" });
    append(runId, "text_delta", { text: "b" });
    append(runId, "run_end", { status: "ok" });
    markRun(db, runId, { status: "ok", endedAt: Date.now() });

    const app = await makeApp();
    try {
      const page1 = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/events?after=0&limit=2`,
        cookies: { dc_session: cookie },
      });
      expect(page1.statusCode).toBe(200);
      expect(page1.headers["cache-control"]).toBe("no-store");
      expect(page1.json()).toEqual({
        runId,
        status: "ok",
        events: [
          { seq: 1, event: { type: "run_start", payload: { startedAt: 1 } } },
          { seq: 2, event: { type: "text_delta", payload: { text: "a" } } },
        ],
        lastSeq: 2,
        hasMore: true,
        done: false,
      });

      const page2 = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/events?after=2&limit=2`,
        cookies: { dc_session: cookie },
      });
      expect(page2.statusCode).toBe(200);
      expect(page2.json()).toEqual({
        runId,
        status: "ok",
        events: [
          { seq: 3, event: { type: "text_delta", payload: { text: "b" } } },
          { seq: 4, event: { type: "run_end", payload: { status: "ok" } } },
        ],
        lastSeq: 4,
        hasMore: false,
        done: true,
      });

      const page3 = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/events?after=4&limit=2`,
        cookies: { dc_session: cookie },
      });
      expect(page3.statusCode).toBe(200);
      expect(page3.json()).toEqual({
        runId,
        status: "ok",
        events: [],
        lastSeq: 4,
        hasMore: false,
        done: true,
      });
    } finally {
      await app.close();
    }
  });

  it("emits one synthetic run_end when polling a terminal run without persisted run_end", async () => {
    const runId = createTestRun();
    append(runId, "run_start", { startedAt: 1 });
    markRun(db, runId, { status: "error", endedAt: Date.now(), error: "boom" });

    const app = await makeApp();
    try {
      const first = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/events?after=0`,
        cookies: { dc_session: cookie },
      });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({
        runId,
        status: "error",
        events: [
          { seq: 1, event: { type: "run_start", payload: { startedAt: 1 } } },
          { seq: 2, event: { type: "run_end", payload: { status: "error", error: "boom" } } },
        ],
        lastSeq: 2,
        hasMore: false,
        done: true,
      });

      const second = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/events?after=2`,
        cookies: { dc_session: cookie },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual({
        runId,
        status: "error",
        events: [],
        lastSeq: 2,
        hasMore: false,
        done: true,
      });
    } finally {
      await app.close();
    }
  });

  it("enforces ownership and chat.use permission on run event polling", async () => {
    const runId = createTestRun();
    const otherId = randomUUID();
    insertUser(db, {
      id: otherId,
      username: "bob",
      passwordHash: await hashPassword("bob-pass-123"),
      role: "user",
      createdAt: Date.now(),
    });
    const otherCookie = await createSessionSigner(testConfig.appSecret).sign({
      sub: otherId,
      username: "bob",
      role: "user",
    });
    const noChatRole = createRole(db, { name: "no_chat", permissions: [] });
    setUserRoles(db, otherId, [noChatRole.id]);

    const thirdId = randomUUID();
    insertUser(db, {
      id: thirdId,
      username: "carol",
      passwordHash: await hashPassword("carol-pass-123"),
      role: "user",
      createdAt: Date.now(),
    });
    const thirdCookie = await createSessionSigner(testConfig.appSecret).sign({
      sub: thirdId,
      username: "carol",
      role: "user",
    });

    const app = await makeApp();
    try {
      const forbidden = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/events`,
        cookies: { dc_session: otherCookie },
      });
      expect(forbidden.statusCode).toBe(403);

      const notFound = await app.inject({
        method: "GET",
        url: `/api/runs/${runId}/events`,
        cookies: { dc_session: thirdCookie },
      });
      expect(notFound.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
