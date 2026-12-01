import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { hashPassword } from "../src/auth/password.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { artifacts, queryAudit } from "../src/db/schema.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { createRole, setUserRoles } from "../src/db/repositories/roles.js";
import { createRun } from "../src/db/repositories/runs.js";
import { insertUser } from "../src/db/repositories/users.js";
import { RunEventBus } from "../src/agent/event-bus.js";
import type { RuntimeManager } from "../src/agent/runtime.js";
import { recordAudit } from "../src/services/audit.js";
import { ArtifactStore, type ColumnInfo } from "../src/services/artifacts.js";
import { testConfig } from "./helpers/config.js";

const columns: ColumnInfo[] = [
  { name: "id", type: "number" },
  { name: "name", type: "string" },
];

let root: string;
let db: Db;
let store: ArtifactStore;
let app: Awaited<ReturnType<typeof buildApp>>;
let userId: string;
let otherUserId: string;
let adminId: string;
let cookie: string;
let otherCookie: string;
let adminCookie: string;
let datasourceId: string;
let conversationId: string;

const fakeRuntime = {
  bus: new RunEventBus(),
  enqueued: [] as unknown[],
  position: 1,
  abort: vi.fn(() => true),
  remove: vi.fn(async () => undefined),
  isBusy: vi.fn(() => false),
  shutdown: vi.fn(async () => undefined),
  getOrCreate: vi.fn(() => ({
    queueLength: 0,
    enqueue: () => 1,
  })),
};

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-artifacts-api-"));
  const handle = createDb(":memory:");
  db = handle.db;
  migrateDb(db);

  const signer = createSessionSigner(testConfig.appSecret);
  userId = randomUUID();
  otherUserId = randomUUID();
  adminId = randomUUID();
  for (const [id, username, role] of [
    [userId, "alice", "user"],
    [otherUserId, "bob", "user"],
    [adminId, "root", "admin"],
  ] as const) {
    insertUser(db, {
      id,
      username,
      passwordHash: await hashPassword(`${username}-pass-123`),
      role,
      createdAt: Date.now(),
    });
  }
  cookie = await signer.sign({ sub: userId, username: "alice", role: "user" });
  otherCookie = await signer.sign({ sub: otherUserId, username: "bob", role: "user" });
  adminCookie = await signer.sign({ sub: adminId, username: "root", role: "admin" });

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
    createdBy: userId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  conversationId = createConversation(db, { userId, datasourceId, title: "chat" }).id;

  store = new ArtifactStore(db, path.join(root, "artifacts"));
  await store.init();
  app = await buildApp({
    config: {
      ...testConfig,
      dataDir: root,
      agentAuthPath: path.join(root, "agent", "auth.json"),
    },
    db,
    enableRateLimit: false,
    agentRuntime: fakeRuntime as unknown as RuntimeManager,
    artifacts: store,
  });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function seedResult(
  rows: unknown[][],
  options: {
    owner?: string;
    conversation?: string | null;
    runId?: string | null;
    count?: number;
  } = {},
): Promise<string> {
  const writer = store.openResult({
    userId: options.owner ?? userId,
    conversationId: options.conversation === undefined ? conversationId : options.conversation,
    runId: options.runId ?? null,
  });
  for (const row of rows) await writer.write(row);
  const meta = await writer.finish({
    columns,
    rowCount: options.count ?? rows.length,
    truncated: false,
  });
  return meta.id;
}

function seedRawResult(input: {
  owner?: string;
  conversation?: string | null;
  rowCount: number;
  storagePath?: string | null;
  kind?: "result" | "chart";
}): string {
  const id = randomUUID();
  db.insert(artifacts)
    .values({
      id,
      conversationId: input.conversation === undefined ? conversationId : input.conversation,
      userId: input.owner ?? userId,
      runId: null,
      kind: input.kind ?? "result",
      storagePath: input.storagePath === undefined ? null : input.storagePath,
      columnsJson: JSON.stringify(columns),
      rowCount: input.rowCount,
      truncated: 0,
      specJson: input.kind === "chart" ? JSON.stringify({ series: [] }) : null,
      createdAt: Date.now(),
    })
    .run();
  return id;
}

function get(url: string, withCookie = cookie) {
  return app.inject({ method: "GET", url, cookies: { dc_session: withCookie } });
}

/** The audit row is written after the response stream settles, just after inject resolves. */
async function exportAudits(expected = 1) {
  const deadline = Date.now() + 2_000;
  for (;;) {
    const rows = db.select().from(queryAudit).where(eq(queryAudit.action, "export")).all();
    if (rows.length >= expected || Date.now() >= deadline) return rows;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("artifact metadata and rows", () => {
  it("returns metadata to the owner and admins, hides it from others", async () => {
    const id = await seedResult([[1, "alice"]]);

    const own = await get(`/api/artifacts/${id}`);
    expect(own.statusCode).toBe(200);
    expect(own.json()).toMatchObject({
      id,
      kind: "result",
      conversationId,
      rowCount: 1,
      truncated: false,
      columns,
      spec: null,
    });

    expect((await get(`/api/artifacts/${id}`, adminCookie)).statusCode).toBe(200);
    expect((await get(`/api/artifacts/${id}`, otherCookie)).statusCode).toBe(404);
    expect((await get("/api/artifacts/not-a-uuid")).statusCode).toBe(400);
    expect((await get(`/api/artifacts/${randomUUID()}`)).statusCode).toBe(404);
  });

  it("paginates rows with a streaming offset and reports the full total", async () => {
    const rows = Array.from({ length: 5 }, (_, index) => [index + 1, `row-${index + 1}`]);
    const id = await seedResult(rows);

    const page = await get(`/api/artifacts/${id}/rows?offset=1&limit=2`);
    expect(page.statusCode).toBe(200);
    expect(page.json()).toEqual({
      columns,
      rows: [
        [2, "row-2"],
        [3, "row-3"],
      ],
      total: 5,
    });

    const tail = await get(`/api/artifacts/${id}/rows?offset=99&limit=10`);
    expect(tail.statusCode).toBe(200);
    expect(tail.json()).toEqual({ columns, rows: [], total: 5 });

    const defaults = await get(`/api/artifacts/${id}/rows`);
    expect(defaults.json().rows).toHaveLength(5);

    expect((await get(`/api/artifacts/${id}/rows?limit=0`)).statusCode).toBe(400);
    expect((await get(`/api/artifacts/${id}/rows?limit=1001`)).statusCode).toBe(400);
    expect((await get(`/api/artifacts/${id}/rows?offset=-1`)).statusCode).toBe(400);
    expect((await get(`/api/artifacts/${id}/rows`, otherCookie)).statusCode).toBe(404);
  });

  it("returns 410 when the backing file disappeared", async () => {
    const id = await seedResult([[1, "gone"]]);
    const record = store.get(id);
    expect(record?.storagePath).toBeTruthy();
    fs.rmSync(path.join(root, "artifacts", record!.storagePath));

    const meta = await get(`/api/artifacts/${id}`);
    expect(meta.statusCode).toBe(200);

    const rows = await get(`/api/artifacts/${id}/rows`);
    expect(rows.statusCode).toBe(410);
    expect(rows.json().error.code).toBe("ARTIFACT_GONE");

    const download = await get(`/api/artifacts/${id}/download`);
    expect(download.statusCode).toBe(410);
  });

  it("returns chart artifacts without attempting to read rows", async () => {
    const id = seedRawResult({ rowCount: 12, kind: "chart" });

    const meta = await get(`/api/artifacts/${id}`);
    expect(meta.statusCode).toBe(200);
    expect(meta.json().spec).toEqual({ series: [] });

    const rows = await get(`/api/artifacts/${id}/rows`);
    expect(rows.statusCode).toBe(200);
    expect(rows.json()).toEqual({ columns, rows: [], total: 12 });

    const download = await get(`/api/artifacts/${id}/download`);
    expect(download.statusCode).toBe(400);
    expect(download.json().error.code).toBe("NOT_EXPORTABLE");
  });
});

describe("artifact download", () => {
  it("paginates and exports a 1000-row artifact end to end", async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => [index + 1, `row-${index + 1}`]);
    const id = await seedResult(rows);

    const tail = await get(`/api/artifacts/${id}/rows?offset=500&limit=1000`);
    expect(tail.statusCode).toBe(200);
    expect(tail.json().total).toBe(1000);
    expect(tail.json().rows).toHaveLength(500);
    expect(tail.json().rows[0]).toEqual([501, "row-501"]);
    expect(tail.json().rows.at(-1)).toEqual([1000, "row-1000"]);

    const head = await get(`/api/artifacts/${id}/rows?offset=0&limit=1`);
    expect(head.json()).toEqual({ columns, rows: [[1, "row-1"]], total: 1000 });

    const response = await get(`/api/artifacts/${id}/download?format=csv`);
    expect(response.statusCode).toBe(200);
    const lines = response.body.split("\r\n");
    expect(lines[0]).toBe("\uFEFFid,name");
    expect(lines[1]).toBe("1,row-1");
    expect(lines[1000]).toBe("1000,row-1000");
    // header + 1000 data rows + the trailing empty segment after the final CRLF
    expect(lines).toHaveLength(1002);
    expect(lines.filter((line) => line !== "")).toHaveLength(1001);
  });

  it("streams CSV with a BOM and RFC4180 escaping", async () => {
    const id = await seedResult([
      [1, "a,b"],
      [2, 'x"y'],
      [3, "line\nbreak"],
    ]);

    const response = await get(`/api/artifacts/${id}/download?format=csv`);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(String(response.headers["content-disposition"])).toContain("attachment;");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toBe(
      '\uFEFFid,name\r\n1,"a,b"\r\n2,"x""y"\r\n3,"line\nbreak"\r\n',
    );
  });

  it("streams a readable XLSX workbook", async () => {
    const id = await seedResult([
      [1, "alice"],
      [2, null],
    ]);

    const response = await get(`/api/artifacts/${id}/download?format=xlsx`);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("spreadsheetml.sheet");
    expect(response.rawPayload.subarray(0, 2).toString("latin1")).toBe("PK");

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(
      Buffer.from(response.rawPayload) as unknown as Parameters<typeof workbook.xlsx.load>[0],
    );
    const sheet = workbook.worksheets[0];
    expect(sheet).toBeDefined();
    if (!sheet) return;
    expect(sheet.getRow(1).values).toEqual([undefined, "id", "name"]);
    expect(sheet.getRow(3).getCell(2).value).toBeNull();
    expect(sheet.actualRowCount).toBe(3);
  });

  it("rejects exports above the row cap with 413", async () => {
    const id = seedRawResult({ rowCount: 100_001, storagePath: "missing.jsonl.gz" });
    const response = await get(`/api/artifacts/${id}/download?format=csv`);
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe("EXPORT_TOO_LARGE");
  });

  it("hides other users' artifacts and audits successful exports", async () => {
    const run = createRun(db, { conversationId, userId });
    const id = await seedResult([[1, "a"]], { runId: run.id });
    recordAudit(db, {
      runId: run.id,
      conversationId,
      userId,
      datasourceId,
      action: "query",
      sqlText: "select 1 as id, 'a' as name",
      status: "ok",
      rowCount: 1,
    });

    expect((await get(`/api/artifacts/${id}/download?format=csv`, otherCookie)).statusCode).toBe(
      404,
    );

    const response = await get(`/api/artifacts/${id}/download?format=csv`);
    expect(response.statusCode).toBe(200);

    const audits = await exportAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      runId: run.id,
      conversationId,
      userId,
      datasourceId,
      action: "export",
      status: "ok",
      rowCount: 1,
      sqlText: "select 1 as id, 'a' as name",
    });
  });

  it("writes the ok export audit only after the stream finishes", async () => {
    const id = await seedResult([[1, "a"]]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = store.openRows.bind(store);
    const spy = vi.spyOn(store, "openRows").mockImplementation((artifactId) =>
      (async function* () {
        const inner = original(artifactId);
        const first = await inner.next();
        try {
          if (!first.done) yield first.value;
          await gate;
          for (;;) {
            const next = await inner.next();
            if (next.done) return;
            yield next.value;
          }
        } finally {
          await inner.return(undefined);
        }
      })(),
    );

    try {
      const pending = get(`/api/artifacts/${id}/download?format=csv`);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(
        db.select().from(queryAudit).where(eq(queryAudit.action, "export")).all(),
      ).toHaveLength(0);
      release();
      const response = await pending;
      expect(response.statusCode).toBe(200);
    } finally {
      spy.mockRestore();
    }

    const audits = await exportAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ status: "ok", rowCount: 1 });
  });

  it("records exactly one error audit when the export stream breaks", async () => {
    const id = await seedResult([
      [1, "a"],
      [2, "b"],
    ]);
    const spy = vi.spyOn(store, "openRows").mockImplementation(() =>
      (async function* () {
        yield [1, "a"];
        throw new Error("synthetic stream failure");
      })(),
    );

    try {
      const response = await get(`/api/artifacts/${id}/download?format=csv`);
      expect(response.statusCode).toBe(200);
    } catch {
      // Fastify inject surfaces the mid-stream socket error as a rejected request.
    } finally {
      spy.mockRestore();
    }

    const audits = await exportAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ status: "error" });
    expect(audits[0]?.errorMessage ?? "").toContain("synthetic stream failure");
  });

  it("lets admins download another user's artifact", async () => {
    const id = await seedResult([[1, "a"]]);
    const response = await get(`/api/artifacts/${id}/download?format=csv`, adminCookie);
    expect(response.statusCode).toBe(200);
    const audit = (await exportAudits())[0];
    expect(audit?.userId).toBe(adminId);
  });
});

describe("multi-sheet excel workbook download", () => {
  it("streams a multi-sheet XLSX workbook with sanitized UTF-8 filename and records one audit row", async () => {
    const run = createRun(db, { conversationId, userId });
    const a1 = await seedResult(
      [
        [1, "alice"],
        [2, "bob"],
      ],
      { runId: run.id },
    );
    const a2 = await seedResult([[3, "charlie"]], { runId: run.id });
    recordAudit(db, {
      runId: run.id,
      conversationId,
      userId,
      datasourceId,
      action: "query",
      sqlText: "select id, name from users",
      status: "ok",
      rowCount: 3,
    });

    const excel = store.createExcel({
      conversationId,
      userId,
      runId: run.id,
      spec: {
        filename: "2025/Q1:销售分析",
        sheets: [
          { name: "区域汇总", artifactId: a1, rowCount: 2 },
          { name: "明细", artifactId: a2, rowCount: 1 },
        ],
        totalRows: 3,
      },
      rowCount: 3,
    });

    const csvDenied = await get(`/api/artifacts/${excel.id}/download?format=csv`);
    expect(csvDenied.statusCode).toBe(400);
    expect(csvDenied.json().error.code).toBe("NOT_EXPORTABLE");

    const response = await get(`/api/artifacts/${excel.id}/download?format=xlsx`);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("spreadsheetml.sheet");
    expect(decodeURIComponent(String(response.headers["content-disposition"]))).toContain(
      "2025-Q1-销售分析.xlsx",
    );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(
      Buffer.from(response.rawPayload) as unknown as Parameters<typeof workbook.xlsx.load>[0],
    );
    expect(workbook.worksheets.map((ws) => ws.name)).toEqual(["区域汇总", "明细"]);
    expect(workbook.getWorksheet("区域汇总")!.getRow(2).values).toEqual([undefined, 1, "alice"]);
    expect(workbook.getWorksheet("明细")!.getRow(2).values).toEqual([undefined, 3, "charlie"]);

    const audits = await exportAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "export",
      status: "ok",
      rowCount: 3,
      userId,
      datasourceId,
    });
    expect(JSON.parse(audits[0]!.detailJson!)).toMatchObject({
      artifactId: excel.id,
      format: "xlsx",
      sheetCount: 2,
      sheetArtifactIds: [a1, a2],
    });
  });

  it("denies excel download without export.data permission", async () => {
    const noExportId = randomUUID();
    insertUser(db, {
      id: noExportId,
      username: "noexport",
      passwordHash: await hashPassword("pass-123"),
      role: "user",
      createdAt: Date.now(),
    });
    const chatOnlyRole = createRole(db, { name: "chat-only", permissions: ["chat.use"] });
    setUserRoles(db, noExportId, [chatOnlyRole.id]);
    const noExportCookie = await createSessionSigner(testConfig.appSecret).sign({
      sub: noExportId,
      username: "noexport",
      role: "user",
    });

    const conv = createConversation(db, { userId: noExportId, datasourceId }).id;
    const sheetId = await seedResult([[1, "a"]], { owner: noExportId, conversation: conv });
    const excel = store.createExcel({
      conversationId: conv,
      userId: noExportId,
      runId: null,
      spec: {
        filename: "无权下载",
        sheets: [{ name: "Sheet1", artifactId: sheetId, rowCount: 1 }],
        totalRows: 1,
      },
      rowCount: 1,
    });

    const denied = await get(`/api/artifacts/${excel.id}/download?format=xlsx`, noExportCookie);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.permission).toBe("export.data");
  });

  it("returns 410 if any backing sheet file disappeared and 413 if total rows exceed cap", async () => {
    const a1 = await seedResult([[1, "ok"]]);
    const a2 = await seedResult([[2, "missing"]]);
    const a2Record = store.get(a2)!;
    fs.rmSync(path.join(root, "artifacts", a2Record.storagePath));

    const missingWorkbook = store.createExcel({
      conversationId,
      userId,
      runId: null,
      spec: {
        filename: "缺文件",
        sheets: [
          { name: "s1", artifactId: a1, rowCount: 1 },
          { name: "s2", artifactId: a2, rowCount: 1 },
        ],
        totalRows: 2,
      },
      rowCount: 2,
    });
    const gone = await get(`/api/artifacts/${missingWorkbook.id}/download?format=xlsx`);
    expect(gone.statusCode).toBe(410);
    expect(gone.json().error.code).toBe("ARTIFACT_GONE");

    const big1 = seedRawResult({ rowCount: 60_000, storagePath: "a.jsonl.gz" });
    const big2 = seedRawResult({ rowCount: 40_001, storagePath: "b.jsonl.gz" });
    const largeWorkbook = store.createExcel({
      conversationId,
      userId,
      runId: null,
      spec: {
        filename: "超限",
        sheets: [
          { name: "s1", artifactId: big1, rowCount: 60_000 },
          { name: "s2", artifactId: big2, rowCount: 40_001 },
        ],
        totalRows: 100_001,
      },
      rowCount: 100_001,
    });
    const tooLarge = await get(`/api/artifacts/${largeWorkbook.id}/download?format=xlsx`);
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json().error.code).toBe("EXPORT_TOO_LARGE");
  });

  it("rejects excel download with 404 when a referenced sheet fails department scope", async () => {
    const scopedDsId = randomUUID();
    insertDatasource(db, {
      id: scopedDsId,
      name: "scoped-ds",
      type: "mysql",
      host: "127.0.0.1",
      port: 3306,
      database: "scoped",
      username: "scoped",
      passwordCipher: "cipher",
      createdBy: userId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      dataScopeMode: "enabled",
    });
    const scopedConv = createConversation(db, { userId, datasourceId: scopedDsId }).id;
    const legacyRun = createRun(db, { conversationId: scopedConv, userId });
    const hiddenSheet = await seedResult([[1, "secret"]], {
      conversation: scopedConv,
      runId: legacyRun.id,
    });
    const excel = store.createExcel({
      conversationId: scopedConv,
      userId,
      runId: null,
      spec: {
        filename: "受控导出",
        sheets: [{ name: "Sheet1", artifactId: hiddenSheet, rowCount: 1 }],
        totalRows: 1,
      },
      rowCount: 1,
    });

    const denied = await get(`/api/artifacts/${excel.id}/download?format=xlsx`);
    expect(denied.statusCode).toBe(404);
  });

  it("serves image artifacts with nosniff for owner/admin and rejects cross-user or missing files", async () => {
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8AAAAMBAQAY3Y2wAAAAAElFTkSuQmCC",
      "base64",
    );
    const meta = await store.createImage({
      conversationId,
      userId,
      runId: null,
      pngBuffer: pngBytes,
      spec: { title: "测试分布图", mimeType: "image/png", sizeBytes: pngBytes.length },
    });

    const okRes = await get(`/api/artifacts/${meta.id}/image`);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers["content-type"]).toBe("image/png");
    expect(okRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(okRes.rawPayload.equals(pngBytes)).toBe(true);

    expect((await get(`/api/artifacts/${meta.id}/image`, adminCookie)).statusCode).toBe(200);
    expect((await get(`/api/artifacts/${meta.id}/image`, otherCookie)).statusCode).toBe(404);

    // Non-image artifact rejected
    const resId = await seedResult([[1, "a"]]);
    expect((await get(`/api/artifacts/${resId}/image`)).statusCode).toBe(404);

    // Missing file returns 410 ARTIFACT_GONE
    fs.rmSync(path.join(root, "artifacts", `${meta.id}.png`));
    const goneRes = await get(`/api/artifacts/${meta.id}/image`);
    expect(goneRes.statusCode).toBe(410);
    expect(goneRes.json().error.code).toBe("ARTIFACT_GONE");
  });
});
