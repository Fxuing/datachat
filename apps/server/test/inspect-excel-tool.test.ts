import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInspectExcelTool } from "../src/agent/tools/inspect-excel.js";
import type { AgentToolContext } from "../src/agent/tools/context.js";
import { PoolRegistry } from "../src/agent/datasource/pool.js";
import type { ScriptSandboxRunner } from "../src/agent/skill-sandbox.js";
import { hashPassword } from "../src/auth/password.js";
import { createDb, type DbHandle } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertConversationFile } from "../src/db/repositories/conversation-files.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { createRole, setUserRoles } from "../src/db/repositories/roles.js";
import { insertUser } from "../src/db/repositories/users.js";
import { ArtifactStore } from "../src/services/artifacts.js";
import { parseUploadedFiles } from "../src/services/file-import.js";
import { writeConversationRawFile } from "../src/services/file-store.js";
import { testConfig } from "./helpers/config.js";

async function buildComplexXlsxBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const hidden = wb.addWorksheet("口径说明", { state: "hidden" });
  hidden.addRow(["指标", "说明"]);
  hidden.addRow(["毛利率", "(收入-成本)/收入"]);

  const ws = wb.addWorksheet("经营汇总");
  ws.addRow(["2026年帆软报表"]);
  ws.mergeCells("A1:D1");
  ws.addRow(["区域", "Q1", null, "Q2"]);
  ws.addRow([null, "收入", "成本", "收入"]);
  ws.mergeCells("A2:A3");
  ws.mergeCells("B2:C2");
  const r4 = ws.addRow(["华东", 100, 60, { formula: "B4*1.2", result: 120 }]);
  r4.getCell(1).font = { bold: true };
  r4.getCell(1).alignment = { indent: 1 };
  r4.getCell(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFEFEFEF" },
  };
  ws.addRow(["小计", 100, 60, { formula: "D4" }]);
  const raw = await wb.xlsx.writeBuffer();
  return Buffer.from(raw);
}

let root: string;
let handle: DbHandle;
let artifacts: ArtifactStore;
let userId: string;
let otherUserId: string;
let conversationId: string;
let otherConversationId: string;
let fileId: string;

const dummyRunner: ScriptSandboxRunner = {
  async execute() {
    return { status: "ok", exitCode: 0, durationMs: 1, stdout: "", stderr: "" };
  },
};

function makeCtx(overrides: Partial<AgentToolContext> = {}): AgentToolContext {
  return {
    db: handle.db,
    config: {
      ...testConfig,
      dataDir: root,
      codeAnalysisEnabled: true,
      skillSandboxUrl: "http://127.0.0.1:8090",
    },
    pools: new PoolRegistry(),
    artifacts,
    sandboxRunner: dummyRunner,
    userId,
    conversationId,
    datasourceId: null,
    sourceKind: "file",
    runId: "run-1",
    skillsDir: path.join(root, "skills", conversationId),
    ...overrides,
  };
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-inspect-excel-"));
  handle = createDb(path.join(root, "test.db"));
  migrateDb(handle.db);
  artifacts = new ArtifactStore(handle.db, path.join(root, "artifacts"));
  await artifacts.init();

  userId = randomUUID();
  otherUserId = randomUUID();
  for (const [id, username] of [
    [userId, "alice"],
    [otherUserId, "bob"],
  ] as const) {
    insertUser(handle.db, {
      id,
      username,
      passwordHash: await hashPassword("pass-123"),
      role: "user",
      createdAt: Date.now(),
    });
  }
  const role = createRole(handle.db, {
    name: "file-analyst",
    permissions: ["chat.use", "analysis.code.run"],
  });
  setUserRoles(handle.db, userId, [role.id]);

  conversationId = createConversation(handle.db, {
    userId,
    sourceKind: "file",
    datasourceId: null,
  }).id;
  otherConversationId = createConversation(handle.db, {
    userId: otherUserId,
    sourceKind: "file",
    datasourceId: null,
  }).id;

  const buffer = await buildComplexXlsxBuffer();
  const parsed = await parseUploadedFiles([{ fileName: "帆软汇总.xlsx", buffer }]);
  const fileRes = parsed.files[0]!;
  fileId = randomUUID();
  insertConversationFile(handle.db, {
    id: fileId,
    conversationId,
    userId,
    fileName: fileRes.fileName,
    fileType: fileRes.fileType,
    sizeBytes: fileRes.sizeBytes,
    headerRow: fileRes.headerRow,
    tableCount: fileRes.tableCount,
    rowCount: fileRes.rowCount,
  });
  await writeConversationRawFile({
    dataDir: root,
    conversationId,
    fileId,
    fileType: fileRes.fileType,
    buffer,
    profile: fileRes.profile,
  });
});

afterEach(() => {
  handle.sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("inspect_excel tool", () => {
  it("lists conversation files with complexity profile and inspects bounded ranges, merges, formulas, styles, and hidden sheets", async () => {
    const tool = createInspectExcelTool(makeCtx());

    const listRes = await tool.execute("call-list", {}, undefined, undefined, makeCtx() as never);
    expect(listRes.isError).toBeUndefined();
    const listBody = JSON.parse((listRes.content[0] as { text: string }).text) as {
      canUsePythonAnalyze: boolean;
      files: Array<{ fileId: string; complexity: string; hiddenSheetCount: number }>;
    };
    expect(listBody.canUsePythonAnalyze).toBe(true);
    expect(listBody.files[0]).toMatchObject({
      fileId,
      complexity: "complex",
      hiddenSheetCount: 1,
    });

    const inspectRes = await tool.execute(
      "call-main",
      { fileId, rowStart: 1, rowEnd: 10, colStart: 1, colEnd: 4, includeStyles: true },
      undefined,
      undefined,
      makeCtx() as never,
    );
    expect(inspectRes.isError).toBeUndefined();
    const body = JSON.parse((inspectRes.content[0] as { text: string }).text) as {
      targetSheet: { name: string };
      mergedRanges: string[];
      rows: Array<{
        rowNumber: number;
        cells: Record<string, string | number>;
        styles?: Record<string, { bold?: boolean; indent?: number; fill?: string }>;
      }>;
    };
    expect(body.targetSheet.name).toBe("经营汇总");
    expect(body.mergedRanges).toEqual(expect.arrayContaining(["A1:D1", "A2:A3", "B2:C2"]));
    const row3 = body.rows.find((r) => r.rowNumber === 3)!;
    expect(row3.cells.A).toBe("[merged<-A2]");
    expect(row3.cells.C).toBe("成本");
    const row4 = body.rows.find((r) => r.rowNumber === 4)!;
    expect(String(row4.cells.D)).toContain("[formula:=B4*1.2]");
    expect(row4.styles?.A).toMatchObject({ bold: true, indent: 1, fill: "#FFEFEFEF" });
    const row5 = body.rows.find((r) => r.rowNumber === 5)!;
    expect(String(row5.cells.D)).toBe("120 [formula:=D4]");

    // Can also inspect hidden sheets explicitly.
    const hiddenRes = await tool.execute(
      "call-hidden",
      { fileId, sheet: "口径说明" },
      undefined,
      undefined,
      makeCtx() as never,
    );
    expect(hiddenRes.isError).toBeUndefined();
    const hiddenBody = JSON.parse((hiddenRes.content[0] as { text: string }).text) as {
      targetSheet: { name: string; state: string };
      rows: Array<{ rowNumber: number; cells: Record<string, string> }>;
    };
    expect(hiddenBody.targetSheet).toMatchObject({ name: "口径说明", state: "hidden" });
    expect(hiddenBody.rows[1]?.cells.B).toBe("(收入-成本)/收入");
  });

  it("enforces file-session, cross-user/cross-conversation ownership, and missing raw file errors", async () => {
    // Non-file session rejected
    const dsTool = createInspectExcelTool(makeCtx({ sourceKind: "datasource", datasourceId: "ds-1" }));
    const dsRes = await dsTool.execute("c1", {}, undefined, undefined, makeCtx() as never);
    expect(dsRes.isError).toBe(true);
    expect(dsRes.details.code).toBe("INVALID_SESSION");

    // Cross-user rejected
    const otherTool = createInspectExcelTool(makeCtx({ userId: otherUserId }));
    const otherRes = await otherTool.execute("c2", { fileId }, undefined, undefined, makeCtx() as never);
    expect(otherRes.isError).toBe(true);
    expect(otherRes.details.code).toBe("CONVERSATION_FORBIDDEN");

    // Foreign conversation rejected
    const foreignTool = createInspectExcelTool(
      makeCtx({ userId: otherUserId, conversationId: otherConversationId }),
    );
    const foreignRes = await foreignTool.execute(
      "c3",
      { fileId },
      undefined,
      undefined,
      makeCtx() as never,
    );
    expect(foreignRes.isError).toBe(true);
    expect(foreignRes.details.code).toBe("FILE_NOT_FOUND");

    // Missing raw file on disk returns RAW_FILE_NOT_FOUND
    fs.rmSync(path.join(root, "files", conversationId, "raw"), { recursive: true, force: true });
    const ownTool = createInspectExcelTool(makeCtx());
    const missingRes = await ownTool.execute(
      "c4",
      { fileId },
      undefined,
      undefined,
      makeCtx() as never,
    );
    expect(missingRes.isError).toBe(true);
    expect(missingRes.details.code).toBe("RAW_FILE_NOT_FOUND");
  });

  it("inspects raw .xlsx files containing openpyxl-style charts and /xl/tables rels via sanitization fallback", async () => {
    const cleanBuffer = await buildComplexXlsxBuffer();
    const zip = await JSZip.loadAsync(cleanBuffer);
    zip.file(
      "xl/charts/chart1.xml",
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"></c:chartSpace>`,
    );
    zip.file(
      "xl/drawings/drawing1.xml",
      `<wsDr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><oneCellAnchor><from><col>0</col><colOff>0</colOff><row>6</row><rowOff>0</rowOff></from><ext cx="100" cy="100"/><graphicFrame><nvGraphicFramePr><cNvPr id="1" name="Chart 1"/><cNvGraphicFramePr/></nvGraphicFramePr><xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></graphicFrame><clientData/></oneCellAnchor></wsDr>`,
    );
    zip.file(
      "xl/drawings/_rels/drawing1.xml.rels",
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="/xl/charts/chart1.xml" Id="rId1"/></Relationships>`,
    );
    zip.file(
      "xl/tables/table1.xml",
      `<table id="1" name="tblSum" displayName="tblSum" ref="A2:D5" headerRowCount="1" xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><tableColumns count="4"><tableColumn id="1" name="A"/><tableColumn id="2" name="B"/><tableColumn id="3" name="C"/><tableColumn id="4" name="D"/></tableColumns></table>`,
    );
    zip.file(
      "xl/worksheets/_rels/sheet2.xml.rels",
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="/xl/drawings/drawing1.xml" Id="rId1"/>` +
        `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="/xl/tables/table1.xml" Id="rId2"/>` +
        `</Relationships>`,
    );
    const sheet2Xml = await zip.file("xl/worksheets/sheet2.xml")!.async("string");
    zip.file(
      "xl/worksheets/sheet2.xml",
      sheet2Xml.replace(
        "</worksheet>",
        `<drawing xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>` +
          `<tableParts count="1"><tablePart xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId2"/></tableParts></worksheet>`,
      ),
    );
    const chartXlsxBuffer = await zip.generateAsync({ type: "nodebuffer" });

    const chartFileId = randomUUID();
    const parsed = await parseUploadedFiles([{ fileName: "带图表报表.xlsx", buffer: chartXlsxBuffer }]);
    const fileRes = parsed.files[0]!;
    insertConversationFile(handle.db, {
      id: chartFileId,
      conversationId,
      userId,
      fileName: fileRes.fileName,
      fileType: fileRes.fileType,
      sizeBytes: fileRes.sizeBytes,
      headerRow: fileRes.headerRow,
      tableCount: fileRes.tableCount,
      rowCount: fileRes.rowCount,
    });
    await writeConversationRawFile({
      dataDir: root,
      conversationId,
      fileId: chartFileId,
      fileType: fileRes.fileType,
      buffer: chartXlsxBuffer,
      profile: fileRes.profile,
    });

    const tool = createInspectExcelTool(makeCtx());
    const res = await tool.execute(
      "c-chart",
      { fileId: chartFileId, sheet: "经营汇总", rowStart: 1, rowEnd: 10, colStart: 1, colEnd: 4 },
      undefined,
      undefined,
      makeCtx() as never,
    );
    expect(res.isError).toBeUndefined();
    const body = JSON.parse((res.content[0] as { text: string }).text) as {
      targetSheet: { name: string };
      mergedRanges: string[];
      rows: Array<{ rowNumber: number; cells: Record<string, string | number> }>;
    };
    expect(body.targetSheet.name).toBe("经营汇总");
    expect(body.mergedRanges).toEqual(expect.arrayContaining(["A1:D1", "A2:A3", "B2:C2"]));
    expect(body.rows.find((r) => r.rowNumber === 4)?.cells.A).toBe("华东");
  });
});
