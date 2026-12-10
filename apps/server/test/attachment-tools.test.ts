import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAttachmentTurnContext } from "../src/agent/attachment-context.js";
import { PoolRegistry } from "../src/agent/datasource/pool.js";
import type { ScriptSandboxRunner } from "../src/agent/skill-sandbox.js";
import { buildAgentTools, type AgentToolContext } from "../src/agent/tools/index.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertConversationAttachment } from "../src/db/repositories/conversation-attachments.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { insertUser } from "../src/db/repositories/users.js";
import { ArtifactStore } from "../src/services/artifacts.js";
import {
  parseAttachmentBuffer,
  toAttachmentImagesMeta,
  toAttachmentTablesMeta,
} from "../src/services/attachment-parser.js";
import { writeAttachmentBundle } from "../src/services/attachment-store.js";
import { testConfig } from "./helpers/config.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

async function makeDocxWithTableAndImage(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Default Extension="png" ContentType="image/png"/>
    </Types>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fig.png"/>
    </Relationships>`,
  );
  zip.file("word/media/fig.png", TINY_PNG);
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <w:body>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
          <w:r><w:t>月度销售分析</w:t></w:r>
        </w:p>
        <w:p>
          <w:r><w:t>关键客户转化率显著改善。</w:t></w:r>
          <w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r>
        </w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>渠道</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>收入</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>直销</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>500</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>渠道</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>320</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

let root: string;
let db: Db;
let artifacts: ArtifactStore;
let userId: string;
let conversationId: string;
let attachmentId: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-att-tools-"));
  db = createDb(":memory:").db;
  migrateDb(db);
  artifacts = new ArtifactStore(db, path.join(root, "artifacts"));
  await artifacts.init();

  userId = randomUUID();
  insertUser(db, {
    id: userId,
    username: "alice",
    passwordHash: "hash",
    role: "admin",
    createdAt: Date.now(),
  });
  const conv = createConversation(db, {
    userId,
    sourceKind: "file",
    datasourceId: null,
  });
  conversationId = conv.id;

  const docx = await makeDocxWithTableAndImage();
  const parsed = await parseAttachmentBuffer({ fileName: "sales.docx", buffer: docx });
  attachmentId = randomUUID();
  await writeAttachmentBundle({
    dataDir: root,
    attachmentId,
    originalBuffer: docx,
    parsed,
  });
  insertConversationAttachment(db, {
    id: attachmentId,
    conversationId,
    userId,
    fileName: parsed.fileName,
    fileType: parsed.fileType,
    mimeType: parsed.mimeType,
    sizeBytes: parsed.sizeBytes,
    pageCount: parsed.pageCount,
    charCount: parsed.charCount,
    tableCount: parsed.tableCount,
    imageCount: parsed.imageCount,
    scannedPages: parsed.scannedPages,
    hasVisualContent: parsed.hasVisualContent,
    outline: parsed.outline,
    tables: toAttachmentTablesMeta(parsed.tables),
    images: toAttachmentImagesMeta(parsed.images),
    warnings: parsed.warnings,
    summary: parsed.summary,
  });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("attachment tools and turn context", () => {
  it("lists, reads, searches, and inspects images according to model vision capability", async () => {
    const ctx: AgentToolContext = {
      db,
      config: { ...testConfig, dataDir: root, codeAnalysisEnabled: true },
      pools: new PoolRegistry(),
      artifacts,
      userId,
      conversationId,
      datasourceId: null,
      sourceKind: "file",
      runId: randomUUID(),
      skillsDir: root,
      modelSupportsVision: true,
    };

    const tools = buildAgentTools(ctx);
    const byName = new Map(tools.map((t) => [t.name, t]));

    const listRes = await byName.get("list_attachments")!.execute("c1", {}, undefined, undefined, {} as never);
    const listJson = JSON.parse((listRes.content[0] as { text: string }).text);
    expect(listJson.modelSupportsVision).toBe(true);
    expect(listJson.attachments).toHaveLength(1);

    const readRes = await byName
      .get("read_attachment")!
      .execute("c2", { attachmentId }, undefined, undefined, {} as never);
    const readJson = JSON.parse((readRes.content[0] as { text: string }).text);
    expect(readJson.chunks[0].text).toContain("月度销售分析");

    const searchRes = await byName
      .get("search_attachment")!
      .execute("c3", { query: "转化率" }, undefined, undefined, {} as never);
    const searchJson = JSON.parse((searchRes.content[0] as { text: string }).text);
    expect(searchJson.hitCount).toBe(1);

    // Vision enabled: returns ImageContent
    const imgRes = await byName
      .get("inspect_attachment_image")!
      .execute("c4", { attachmentId, imageIds: ["img_1"] }, undefined, undefined, {} as never);
    expect(imgRes.isError).toBeUndefined();
    expect(imgRes.content).toHaveLength(2);
    expect(imgRes.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });

    // Vision disabled: refuses with explicit VISION_NOT_SUPPORTED guidance
    ctx.modelSupportsVision = false;
    const noVisionRes = await byName
      .get("inspect_attachment_image")!
      .execute("c5", { attachmentId, imageIds: ["img_1"] }, undefined, undefined, {} as never);
    expect(noVisionRes.isError).toBe(true);
    expect((noVisionRes.content[0] as { text: string }).text).toContain("VISION_NOT_SUPPORTED");
  });

  it("allows python_analyze to read tables extracted from attachments", async () => {
    const executeMock = vi.fn<
      (input: { inputs: Array<{ alias: string; rowCount: number; jsonl: string }> }) => Promise<{
        status: "ok";
        durationMs: number;
        exitCode: number;
        stdout: string;
        stderr: string;
        summary: { total: number };
        images: never[];
      }>
    >(async () => ({
      status: "ok" as const,
      durationMs: 10,
      exitCode: 0,
      stdout: "",
      stderr: "",
      summary: { total: 820 },
      images: [],
    }));
    const ctx: AgentToolContext = {
      db,
      config: { ...testConfig, dataDir: root, codeAnalysisEnabled: true },
      pools: new PoolRegistry(),
      artifacts,
      sandboxRunner: { execute: executeMock } as unknown as ScriptSandboxRunner,
      userId,
      conversationId,
      datasourceId: null,
      sourceKind: "file",
      runId: randomUUID(),
      skillsDir: root,
    };

    const tools = buildAgentTools(ctx, { canRunCodeAnalysis: true });
    const py = tools.find((t) => t.name === "python_analyze")!;
    const res = await py.execute(
      "c6",
      {
        code: "print('ok')",
        inputs: [{ alias: "doc_sales", attachmentId, tableId: "table_1" }],
      },
      undefined,
      undefined,
      {} as never,
    );
    expect(res.isError).toBeUndefined();
    expect(executeMock).toHaveBeenCalledTimes(1);
    const callArg = executeMock.mock.calls[0]![0];
    expect(callArg.inputs[0]).toMatchObject({
      alias: "doc_sales",
      rowCount: 2,
    });
    expect(callArg.inputs[0]!.jsonl).toContain("直销");
  });

  it("emits <vision_unavailable> when model lacks vision and auto-attaches images when vision is enabled", async () => {
    const imgBuf = TINY_PNG;
    const parsedImg = await parseAttachmentBuffer({ fileName: "chart.png", buffer: imgBuf });
    const imgAttId = randomUUID();
    await writeAttachmentBundle({
      dataDir: root,
      attachmentId: imgAttId,
      originalBuffer: imgBuf,
      parsed: parsedImg,
    });
    insertConversationAttachment(db, {
      id: imgAttId,
      conversationId,
      userId,
      fileName: parsedImg.fileName,
      fileType: parsedImg.fileType,
      mimeType: parsedImg.mimeType,
      sizeBytes: parsedImg.sizeBytes,
      imageCount: 1,
      hasVisualContent: true,
      images: toAttachmentImagesMeta(parsedImg.images),
      summary: parsedImg.summary,
    });

    const nonVisionCtx = await buildAttachmentTurnContext({
      db,
      dataDir: root,
      conversationId,
      turnAttachmentIds: [attachmentId, imgAttId],
      modelSupportsVision: false,
    });
    expect(nonVisionCtx.images).toHaveLength(0);
    expect(nonVisionCtx.promptPrefix).toContain("<vision_unavailable>");
    expect(nonVisionCtx.promptPrefix).toContain("chart.png");
    expect(nonVisionCtx.promptPrefix).toContain("<attachment_content");

    const visionCtx = await buildAttachmentTurnContext({
      db,
      dataDir: root,
      conversationId,
      turnAttachmentIds: [attachmentId, imgAttId],
      modelSupportsVision: true,
    });
    expect(visionCtx.images).toHaveLength(1);
    expect(visionCtx.images[0]?.mimeType).toBe("image/png");
    expect(visionCtx.promptPrefix).not.toContain("<vision_unavailable>");
  });

  it("mentions python_analyze for extracted tables only when canRunCodeAnalysis is true", async () => {
    const withoutCode = await buildAttachmentTurnContext({
      db,
      dataDir: root,
      conversationId,
      turnAttachmentIds: [attachmentId],
      modelSupportsVision: false,
      canRunCodeAnalysis: false,
    });
    expect(withoutCode.promptPrefix).toContain("提取表格: table_1");
    expect(withoutCode.promptPrefix).toContain("db_query");
    expect(withoutCode.promptPrefix).not.toContain("python_analyze");

    const withCode = await buildAttachmentTurnContext({
      db,
      dataDir: root,
      conversationId,
      turnAttachmentIds: [attachmentId],
      modelSupportsVision: false,
      canRunCodeAnalysis: true,
    });
    expect(withCode.promptPrefix).toContain("python_analyze");
    expect(withCode.promptPrefix).toContain("attachmentId");
  });
});
