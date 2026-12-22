import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FEEDBACK_MAX_FILE_SIZE_BYTES, FEEDBACK_MAX_FILES_PER_TICKET } from "@datachat/shared";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { hashPassword } from "../src/auth/password.js";
import { createDb, type DbHandle } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertUser } from "../src/db/repositories/users.js";
import { resolveFeedbackAttachmentDir } from "../src/services/feedback-attachments.js";
import { testConfig } from "./helpers/config.js";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "utf8");

async function buildValidDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", "<Types></Types>");
  zip.file("word/document.xml", "<document><body><p>hi</p></body></document>");
  return zip.generateAsync({ type: "nodebuffer" });
}

function buildMultipart(
  fields: Record<string, string>,
  files: Array<{ field?: string; filename: string; contentType?: string; data: Buffer }>,
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----DataChatFeedbackTest${randomUUID().replaceAll("-", "")}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        "utf8",
      ),
    );
  }
  for (const file of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? "files"}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType ?? "application/octet-stream"}\r\n\r\n`,
        "utf8",
      ),
    );
    parts.push(file.data);
    parts.push(Buffer.from("\r\n", "utf8"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

let dataDir: string;
let dbHandle: DbHandle;
let app: Awaited<ReturnType<typeof buildApp>>;
let adminId: string;
let aliceId: string;
let bobId: string;
let adminCookie: string;
let aliceCookie: string;
let bobCookie: string;

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-feedback-test-"));
  dbHandle = createDb(":memory:");
  migrateDb(dbHandle.db);

  adminId = randomUUID();
  aliceId = randomUUID();
  bobId = randomUUID();
  const pwHash = await hashPassword("pass-123456");
  insertUser(dbHandle.db, { id: adminId, username: "admin", passwordHash: pwHash, role: "admin", createdAt: Date.now() });
  insertUser(dbHandle.db, { id: aliceId, username: "alice", passwordHash: pwHash, role: "user", createdAt: Date.now() });
  insertUser(dbHandle.db, { id: bobId, username: "bob", passwordHash: pwHash, role: "user", createdAt: Date.now() });

  const signer = createSessionSigner(testConfig.appSecret);
  adminCookie = await signer.sign({ sub: adminId, username: "admin", role: "admin" });
  aliceCookie = await signer.sign({ sub: aliceId, username: "alice", role: "user" });
  bobCookie = await signer.sign({ sub: bobId, username: "bob", role: "user" });

  app = await buildApp({
    config: { ...testConfig, dataDir, dbPath: path.join(dataDir, "test.db") },
    db: dbHandle.db,
    enableRateLimit: false,
  });
});

afterEach(async () => {
  await app.close();
  dbHandle.sqlite.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("feedback routes", () => {
  it("enforces authentication and admin.feedback permission", async () => {
    const unauth = await app.inject({ method: "GET", url: "/api/feedback" });
    expect(unauth.statusCode).toBe(401);

    const unauthUnread = await app.inject({ method: "GET", url: "/api/feedback/unread" });
    expect(unauthUnread.statusCode).toBe(401);

    const forbidden = await app.inject({
      method: "GET",
      url: "/api/admin/feedback",
      cookies: { dc_session: aliceCookie },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toMatchObject({
      code: "PERMISSION_DENIED",
      permission: "admin.feedback",
    });

    const userUnread = await app.inject({
      method: "GET",
      url: "/api/feedback/unread",
      cookies: { dc_session: aliceCookie },
    });
    expect(userUnread.statusCode).toBe(200);
    expect(userUnread.json()).toEqual({ unreadReplies: 0 });
  });

  it("supports full multi-turn lifecycle, unread badges, status transitions, and delete cleanup", async () => {
    const mp = buildMultipart(
      { category: "bug", title: "导出报错", content: "点击导出 CSV 时提示失败" },
      [
        { filename: "shot.png", contentType: "image/png", data: VALID_PNG },
        { filename: "error.log", contentType: "text/plain", data: Buffer.from("boom\n", "utf8") },
      ],
    );
    const createdRes = await app.inject({
      method: "POST",
      url: "/api/feedback",
      cookies: { dc_session: aliceCookie },
      headers: mp.headers,
      payload: mp.payload,
    });
    expect(createdRes.statusCode).toBe(201);
    const created = createdRes.json().feedback;
    expect(created.status).toBe("open");
    expect(created.messages).toHaveLength(1);
    expect(created.messages[0].attachments).toHaveLength(2);
    const pngAtt = created.messages[0].attachments.find((a: { isImage: boolean }) => a.isImage);
    const logAtt = created.messages[0].attachments.find((a: { isImage: boolean }) => !a.isImage);

    // Admin sees 1 unread ticket.
    const adminUnreadBefore = await app.inject({
      method: "GET",
      url: "/api/feedback/unread",
      cookies: { dc_session: adminCookie },
    });
    expect(adminUnreadBefore.json()).toEqual({ unreadReplies: 0, adminUnread: 1 });

    // Cross-user isolation: Bob gets 404 for Alice's ticket, reply, and attachment.
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/feedback/${created.id}`,
          cookies: { dc_session: bobCookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/feedback/${created.id}/messages`,
          cookies: { dc_session: bobCookie },
          payload: { content: "尝试越权回复" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/feedback/attachments/${pngAtt.id}`,
          cookies: { dc_session: bobCookie },
        })
      ).statusCode,
    ).toBe(404);

    // Attachment security headers.
    const pngRes = await app.inject({
      method: "GET",
      url: `/api/feedback/attachments/${pngAtt.id}`,
      cookies: { dc_session: aliceCookie },
    });
    expect(pngRes.statusCode).toBe(200);
    expect(pngRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(pngRes.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(pngRes.headers["content-disposition"]).toMatch(/^inline;/);

    const logRes = await app.inject({
      method: "GET",
      url: `/api/feedback/attachments/${logAtt.id}`,
      cookies: { dc_session: aliceCookie },
    });
    expect(logRes.statusCode).toBe(200);
    expect(logRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(logRes.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(logRes.headers["content-disposition"]).toMatch(/^attachment;/);

    // Admin views detail (clears admin unread), then replies without explicit status => in_progress.
    const adminDetail = await app.inject({
      method: "GET",
      url: `/api/admin/feedback/${created.id}`,
      cookies: { dc_session: adminCookie },
    });
    expect(adminDetail.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/feedback/unread",
          cookies: { dc_session: adminCookie },
        })
      ).json().adminUnread,
    ).toBe(0);

    const adminReply = await app.inject({
      method: "POST",
      url: `/api/admin/feedback/${created.id}/messages`,
      cookies: { dc_session: adminCookie },
      payload: { content: "收到，正在排查导出逻辑" },
    });
    expect(adminReply.statusCode).toBe(201);
    expect(adminReply.json().feedback.status).toBe("in_progress");

    // Alice sees unread badge = 1, opening clears it to 0.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/feedback/unread",
          cookies: { dc_session: aliceCookie },
        })
      ).json().unreadReplies,
    ).toBe(1);

    const aliceView = await app.inject({
      method: "GET",
      url: `/api/feedback/${created.id}`,
      cookies: { dc_session: aliceCookie },
    });
    expect(aliceView.statusCode).toBe(200);
    expect(aliceView.json().feedback.messages).toHaveLength(2);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/feedback/unread",
          cookies: { dc_session: aliceCookie },
        })
      ).json().unreadReplies,
    ).toBe(0);

    // Admin resolves; user follow-up reopens to open.
    const resolved = await app.inject({
      method: "PATCH",
      url: `/api/admin/feedback/${created.id}`,
      cookies: { dc_session: adminCookie },
      payload: { status: "resolved" },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().feedback.status).toBe("resolved");

    const reopen = await app.inject({
      method: "POST",
      url: `/api/feedback/${created.id}/messages`,
      cookies: { dc_session: aliceCookie },
      payload: { content: "还有一点问题，表头乱码" },
    });
    expect(reopen.statusCode).toBe(201);
    expect(reopen.json().feedback.status).toBe("open");

    // Admin closes; user follow-up is rejected with 409 FEEDBACK_CLOSED.
    await app.inject({
      method: "PATCH",
      url: `/api/admin/feedback/${created.id}`,
      cookies: { dc_session: adminCookie },
      payload: { status: "closed" },
    });
    const closedReply = await app.inject({
      method: "POST",
      url: `/api/feedback/${created.id}/messages`,
      cookies: { dc_session: aliceCookie },
      payload: { content: "再补充一条" },
    });
    expect(closedReply.statusCode).toBe(409);
    expect(closedReply.json().error.code).toBe("FEEDBACK_CLOSED");

    // Verify files exist on disk, then delete ticket and verify disk cleanup.
    const pngDir = resolveFeedbackAttachmentDir(dataDir, pngAtt.id);
    const logDir = resolveFeedbackAttachmentDir(dataDir, logAtt.id);
    expect(fs.existsSync(pngDir)).toBe(true);
    expect(fs.existsSync(logDir)).toBe(true);

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/admin/feedback/${created.id}`,
      cookies: { dc_session: adminCookie },
    });
    expect(delRes.statusCode).toBe(204);
    expect(fs.existsSync(pngDir)).toBe(false);
    expect(fs.existsSync(logDir)).toBe(false);
  });

  it("blocks malicious, mismatched, empty, oversized, and excessive file uploads", async () => {
    const upload = async (files: Array<{ filename: string; contentType?: string; data: Buffer }>) => {
      const mp = buildMultipart(
        { category: "bug", title: "上传测试", content: "检查文件校验" },
        files,
      );
      return app.inject({
        method: "POST",
        url: "/api/feedback",
        cookies: { dc_session: aliceCookie },
        headers: mp.headers,
        payload: mp.payload,
      });
    };

    // Disallowed extensions
    for (const badName of ["xss.svg", "page.html", "run.exe", "archive.zip", "script.sh"]) {
      const res = await upload([{ filename: badName, data: Buffer.from("hello", "utf8") }]);
      expect(res.statusCode, badName).toBe(400);
      expect(res.json().error.code).toBe("UNSUPPORTED_FILE_TYPE");
    }

    // Spoofed magic bytes / invalid content
    const fakePng = await upload([
      { filename: "fake.png", contentType: "image/png", data: Buffer.from("<script>alert(1)</script>") },
    ]);
    expect(fakePng.statusCode).toBe(400);
    expect(fakePng.json().error.code).toBe("INVALID_FILE_CONTENT");

    const fakePdf = await upload([
      { filename: "fake.pdf", contentType: "application/pdf", data: Buffer.from("not a pdf") },
    ]);
    expect(fakePdf.statusCode).toBe(400);
    expect(fakePdf.json().error.code).toBe("INVALID_FILE_CONTENT");

    const fakeDocx = await upload([
      { filename: "fake.docx", data: Buffer.from("PK\x03\x04not-a-real-docx") },
    ]);
    expect(fakeDocx.statusCode).toBe(400);
    expect(fakeDocx.json().error.code).toBe("INVALID_FILE_CONTENT");

    const nulTxt = await upload([
      { filename: "bin.txt", data: Buffer.from([0x61, 0x00, 0x62]) },
    ]);
    expect(nulTxt.statusCode).toBe(400);
    expect(nulTxt.json().error.code).toBe("INVALID_FILE_CONTENT");

    const badJson = await upload([
      { filename: "bad.json", data: Buffer.from("{broken", "utf8") },
    ]);
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json().error.code).toBe("INVALID_FILE_CONTENT");

    // Empty file
    const empty = await upload([{ filename: "empty.txt", data: Buffer.alloc(0) }]);
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe("EMPTY_FILE");

    // Oversized file (> 10 MB)
    const tooBig = await upload([
      { filename: "big.txt", data: Buffer.alloc(FEEDBACK_MAX_FILE_SIZE_BYTES + 1, 0x61) },
    ]);
    expect(tooBig.statusCode).toBe(413);
    expect(tooBig.json().error.code).toBe("FILE_TOO_LARGE");

    // Too many files in one message (> 5)
    const tooMany = await upload(
      Array.from({ length: 6 }, (_, i) => ({ filename: `f${i}.txt`, data: Buffer.from("ok") })),
    );
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json().error.code).toBe("TOO_MANY_FILES");

    // Valid docx & pdf pass cleanly
    const docxBuffer = await buildValidDocx();
    const okRes = await upload([
      { filename: "report.docx", data: docxBuffer },
      { filename: "doc.pdf", data: VALID_PDF },
    ]);
    expect(okRes.statusCode).toBe(201);
    const ticketId = okRes.json().feedback.id as string;

    // Enforce per-ticket attachment limit (20)
    for (let round = 0; round < 3; round += 1) {
      const mp = buildMultipart(
        { content: `batch ${round}` },
        Array.from({ length: 5 }, (_, i) => ({
          filename: `b${round}-${i}.txt`,
          data: Buffer.from("ok"),
        })),
      );
      const res = await app.inject({
        method: "POST",
        url: `/api/feedback/${ticketId}/messages`,
        cookies: { dc_session: aliceCookie },
        headers: mp.headers,
        payload: mp.payload,
      });
      expect(res.statusCode).toBe(201);
    }
    // Currently 2 + 15 = 17 attachments; adding 4 more exceeds 20.
    const overMp = buildMultipart(
      { content: "overflow" },
      Array.from({ length: 4 }, (_, i) => ({
        filename: `over-${i}.txt`,
        data: Buffer.from("ok"),
      })),
    );
    const overRes = await app.inject({
      method: "POST",
      url: `/api/feedback/${ticketId}/messages`,
      cookies: { dc_session: aliceCookie },
      headers: overMp.headers,
      payload: overMp.payload,
    });
    expect(overRes.statusCode).toBe(400);
    expect(overRes.json().error.code).toBe("TOO_MANY_FILES");
    expect(FEEDBACK_MAX_FILES_PER_TICKET).toBe(20);
  });
});
