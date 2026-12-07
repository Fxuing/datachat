import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as mupdf from "mupdf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { hashPassword } from "../src/auth/password.js";
import { RunEventBus } from "../src/agent/event-bus.js";
import type { RuntimeManager } from "../src/agent/runtime.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { replaceGrants } from "../src/db/repositories/grants.js";
import { appendRunEvent } from "../src/db/repositories/run-events.js";
import { markRun } from "../src/db/repositories/runs.js";
import { insertUser } from "../src/db/repositories/users.js";
import { resolveAttachmentDir } from "../src/services/attachment-store.js";
import { testConfig } from "./helpers/config.js";

function encodeMultipart(
  parts: Array<
    | { name: string; value: string }
    | { name: string; filename: string; contentType?: string; content: Buffer | string }
  >,
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----DataChatAttTest${randomUUID().replace(/-/g, "")}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    if ("filename" in part) {
      const content =
        typeof part.content === "string" ? Buffer.from(part.content, "utf8") : part.content;
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: ${part.contentType ?? "application/octet-stream"}\r\n\r\n`,
          "utf8",
        ),
        content,
        Buffer.from("\r\n", "utf8"),
      );
    } else {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}\r\n`,
          "utf8",
        ),
      );
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

function makePdfWithScannedPage(): Buffer {
  const doc = new mupdf.PDFDocument();
  const font = new mupdf.Font("Helvetica");
  const res = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
  const p1 = doc.addPage(
    [0, 0, 595, 842],
    0,
    res,
    "BT /F1 12 Tf 72 720 Td (Annual Revenue Summary 2026 - Detailed Financial Analysis Report) Tj ET",
  );
  doc.insertPage(-1, p1);
  const p2 = doc.addPage([0, 0, 595, 842], 0, res, "");
  doc.insertPage(-1, p2);
  return Buffer.from(doc.saveToBuffer("").asUint8Array());
}

let root: string;
let db: Db;
let userId: string;
let otherUserId: string;
let datasourceId: string;
let cookie: string;
let otherCookie: string;
let busy = false;

const enqueued: Array<{
  runId: string;
  content: string;
  displayContent?: string;
  attachments?: unknown[];
  attachmentIds?: string[];
}> = [];

const fakeRuntime = {
  bus: new RunEventBus(),
  abort: vi.fn(() => true),
  remove: vi.fn(async () => undefined),
  isBusy: vi.fn(() => busy),
  shutdown: vi.fn(async () => undefined),
  getOrCreate: vi.fn(() => ({
    queueLength: 0,
    enqueue: (input: (typeof enqueued)[number]) => {
      enqueued.push(input);
      return 1;
    },
  })),
};

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-att-api-"));
  db = createDb(":memory:").db;
  migrateDb(db);
  busy = false;
  enqueued.length = 0;

  userId = randomUUID();
  otherUserId = randomUUID();
  for (const [id, username] of [
    [userId, "alice"],
    [otherUserId, "bob"],
  ] as const) {
    insertUser(db, {
      id,
      username,
      passwordHash: await hashPassword(`${username}-pass-123`),
      role: "user",
      createdAt: Date.now(),
    });
  }
  const signer = createSessionSigner(testConfig.appSecret);
  cookie = await signer.sign({ sub: userId, username: "alice", role: "user" });
  otherCookie = await signer.sign({ sub: otherUserId, username: "bob", role: "user" });

  datasourceId = randomUUID();
  insertDatasource(db, {
    id: datasourceId,
    name: "demo",
    type: "mysql",
    host: "127.0.0.1",
    port: 3306,
    database: "demo",
    username: "demo",
    passwordCipher: "cipher",
    readOnlyVerified: 1,
    status: "ok",
    createdBy: userId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  replaceGrants(db, datasourceId, [userId]);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

async function withApp<T>(
  fn: (app: Awaited<ReturnType<typeof buildApp>>) => Promise<T>,
): Promise<T> {
  const app = await buildApp({
    config: { ...testConfig, dataDir: root },
    db,
    enableRateLimit: false,
    agentRuntime: fakeRuntime as unknown as RuntimeManager,
  });
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

describe("conversation attachments API", () => {
  it("uploads draft attachments, creates a standalone attachment conversation, sends messages, and cleans up on delete", async () => {
    await withApp(async (app) => {
      const pdfBuf = makePdfWithScannedPage();
      const mp = encodeMultipart([
        { name: "files", filename: "财报.pdf", contentType: "application/pdf", content: pdfBuf },
      ]);
      const uploadRes = await app.inject({
        method: "POST",
        url: "/api/attachments",
        cookies: { dc_session: cookie },
        headers: mp.headers,
        payload: mp.payload,
      });
      expect(uploadRes.statusCode).toBe(201);
      const uploaded = uploadRes.json().attachments[0];
      expect(uploaded).toMatchObject({
        fileName: "财报.pdf",
        fileType: "pdf",
        pageCount: 2,
        scannedPages: [2],
        hasVisualContent: true,
        conversationId: null,
      });

      // Cross-user isolation: bob gets 404
      const forbiddenPreview = await app.inject({
        method: "GET",
        url: `/api/attachments/${uploaded.id}`,
        cookies: { dc_session: otherCookie },
      });
      expect(forbiddenPreview.statusCode).toBe(404);

      // Preview, download, and on-demand PDF page PNG rendering
      const preview = await app.inject({
        method: "GET",
        url: `/api/attachments/${uploaded.id}`,
        cookies: { dc_session: cookie },
      });
      expect(preview.statusCode).toBe(200);
      expect(preview.json().previewText).toContain("Annual Revenue Summary 2026");

      const dl = await app.inject({
        method: "GET",
        url: `/api/attachments/${uploaded.id}/download`,
        cookies: { dc_session: cookie },
      });
      expect(dl.statusCode).toBe(200);
      expect(dl.headers["x-content-type-options"]).toBe("nosniff");

      const pageImg = await app.inject({
        method: "GET",
        url: `/api/attachments/${uploaded.id}/images/page_2`,
        cookies: { dc_session: cookie },
      });
      expect(pageImg.statusCode).toBe(200);
      expect(pageImg.headers["content-type"]).toBe("image/png");
      expect(pageImg.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      // Create standalone document conversation without datasource
      const createConv = await app.inject({
        method: "POST",
        url: "/api/conversations/attachments",
        cookies: { dc_session: cookie },
        payload: { attachmentIds: [uploaded.id] },
      });
      expect(createConv.statusCode).toBe(201);
      const convId = createConv.json().conversation.id as string;
      expect(createConv.json().conversation.sourceKind).toBe("file");
      expect(createConv.json().conversation.datasourceId).toBeNull();

      // Send message with empty text + attachmentId -> defaults prompt
      const sendRes = await app.inject({
        method: "POST",
        url: `/api/conversations/${convId}/messages`,
        cookies: { dc_session: cookie },
        payload: { content: "", attachmentIds: [uploaded.id] },
      });
      expect(sendRes.statusCode).toBe(202);
      const runId = sendRes.json().runId as string;
      expect(enqueued[0]).toMatchObject({
        runId,
        content: "请分析我上传的附件内容",
        attachmentIds: [uploaded.id],
      });
      expect(enqueued[0]?.attachments).toHaveLength(1);

      // Persist user_message & check retry preserves attachments
      appendRunEvent(db, {
        runId,
        conversationId: convId,
        type: "user_message",
        payload: {
          content: "请分析我上传的附件内容",
          attachments: enqueued[0]?.attachments,
        },
      });
      markRun(db, runId, { status: "error", error: "upstream error", endedAt: Date.now() });

      const retryRes = await app.inject({
        method: "POST",
        url: `/api/runs/${runId}/retry`,
        cookies: { dc_session: cookie },
      });
      expect(retryRes.statusCode).toBe(202);
      const retryRunId = retryRes.json().runId as string;
      expect(enqueued[1]?.attachmentIds).toEqual([uploaded.id]);
      expect(enqueued[1]?.attachments).toHaveLength(1);
      appendRunEvent(db, {
        runId: retryRunId,
        conversationId: convId,
        type: "user_message",
        payload: {
          content: "请分析我上传的附件内容",
          attachments: enqueued[1]?.attachments,
        },
      });

      // Conversation detail returns attachments & user.attachments
      const detailRes = await app.inject({
        method: "GET",
        url: `/api/conversations/${convId}`,
        cookies: { dc_session: cookie },
      });
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.json().attachments).toHaveLength(1);
      expect(detailRes.json().messages[0].user.attachments).toHaveLength(1);

      // Public share exposes only fileName and fileType, never attachmentId
      const shareRes = await app.inject({
        method: "POST",
        url: "/api/shares",
        cookies: { dc_session: cookie },
        payload: { conversationId: convId },
      });
      expect(shareRes.statusCode).toBe(201);
      const token = shareRes.json().share.token as string;
      const publicShare = await app.inject({
        method: "GET",
        url: `/api/public/shares/${token}`,
      });
      expect(publicShare.statusCode).toBe(200);
      expect(publicShare.json().messages[0].attachments).toEqual([
        { fileName: "财报.pdf", fileType: "pdf" },
      ]);
      expect(JSON.stringify(publicShare.json())).not.toContain(uploaded.id);

      // Busy conversation rejects attachment delete with 409
      busy = true;
      const busyDel = await app.inject({
        method: "DELETE",
        url: `/api/attachments/${uploaded.id}`,
        cookies: { dc_session: cookie },
      });
      expect(busyDel.statusCode).toBe(409);

      // Deleting conversation cascades to attachment dir on disk
      busy = false;
      const attDir = resolveAttachmentDir(root, uploaded.id);
      expect(fs.existsSync(attDir)).toBe(true);
      const delConv = await app.inject({
        method: "DELETE",
        url: `/api/conversations/${convId}`,
        cookies: { dc_session: cookie },
      });
      expect(delConv.statusCode).toBe(204);
      expect(fs.existsSync(attDir)).toBe(false);
    });
  });

  it("binds draft attachments to a datasource conversation on creation", async () => {
    await withApp(async (app) => {
      const mp = encodeMultipart([
        {
          name: "files",
          filename: "notes.md",
          contentType: "text/markdown",
          content: "# 口径\n\nGMV 为下单金额。",
        },
      ]);
      const uploadRes = await app.inject({
        method: "POST",
        url: "/api/attachments",
        cookies: { dc_session: cookie },
        headers: mp.headers,
        payload: mp.payload,
      });
      expect(uploadRes.statusCode).toBe(201);
      const attId = uploadRes.json().attachments[0].id as string;

      const convRes = await app.inject({
        method: "POST",
        url: "/api/conversations",
        cookies: { dc_session: cookie },
        payload: { datasourceId, attachmentIds: [attId] },
      });
      expect(convRes.statusCode).toBe(201);
      const convId = convRes.json().conversation.id as string;

      const listRes = await app.inject({
        method: "GET",
        url: `/api/conversations/${convId}/attachments`,
        cookies: { dc_session: cookie },
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().attachments).toHaveLength(1);
      expect(listRes.json().attachments[0].fileName).toBe("notes.md");
    });
  });
});
