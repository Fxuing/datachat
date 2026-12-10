import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { insertConversationFile } from "../src/db/repositories/conversation-files.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { createDepartment, setUserDepartments } from "../src/db/repositories/departments.js";
import { createRole, setUserRoles } from "../src/db/repositories/roles.js";
import { createRun, findRun, saveRunScopeSnapshot } from "../src/db/repositories/runs.js";
import { insertUser } from "../src/db/repositories/users.js";
import { queryAudit } from "../src/db/schema.js";
import { hashPassword } from "../src/auth/password.js";
import {
  SandboxError,
  type SandboxExecuteRequest,
  type SandboxExecuteResult,
  type ScriptSandboxRunner,
} from "../src/agent/skill-sandbox.js";
import type { AgentToolContext } from "../src/agent/tools/context.js";
import {
  createPythonAnalyzeTool,
  type PythonAnalyzeParams,
} from "../src/agent/tools/python-analyze.js";
import { PoolRegistry } from "../src/agent/datasource/pool.js";
import { ArtifactStore } from "../src/services/artifacts.js";
import { writeConversationRawFile } from "../src/services/file-store.js";
import { artifactRunVisible } from "../src/services/scope-access.js";
import { testConfig } from "./helpers/config.js";

const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8AAAAMBAQAY3Y2wAAAAAElFTkSuQmCC";

let root: string;
let handle: DbHandle;
let artifacts: ArtifactStore;
let userId: string;
let otherUserId: string;
let datasourceId: string;
let conversationId: string;
let otherConversationId: string;
let runId: string;
let deptAId: string;
let deptBId: string;

class FakeSandboxRunner implements ScriptSandboxRunner {
  calls: SandboxExecuteRequest[] = [];
  nextResult: SandboxExecuteResult = {
    status: "ok",
    exitCode: 0,
    durationMs: 25,
    stdout: "corr=0.91\n",
    stderr: "",
    summary: { r2: 0.83, pvalue: 0.004 },
    columns: [
      { name: "metric", type: "string" },
      { name: "value", type: "number" },
    ],
    resultJsonl: '{"metric":"pearson_r","value":0.91}',
    truncated: false,
    images: [
      {
        filename: "corr.png",
        title: "相关性热力图",
        mimeType: "image/png",
        dataBase64: VALID_PNG_BASE64,
        sizeBytes: Buffer.from(VALID_PNG_BASE64, "base64").length,
        width: 1,
        height: 1,
      },
    ],
  };
  nextError: Error | null = null;

  async execute(request: SandboxExecuteRequest): Promise<SandboxExecuteResult> {
    this.calls.push(request);
    if (this.nextError) throw this.nextError;
    return this.nextResult;
  }
}

async function createResultArtifact(opts: {
  ownerId: string;
  convId: string;
  targetRunId: string;
  rows: unknown[][];
  truncated?: boolean;
}) {
  const writer = artifacts.openResult({
    userId: opts.ownerId,
    conversationId: opts.convId,
    runId: opts.targetRunId,
  });
  for (const row of opts.rows) {
    await writer.write(row);
  }
  return writer.finish({
    columns: [
      { name: "x", type: "number" },
      { name: "y", type: "number" },
    ],
    rowCount: opts.rows.length,
    truncated: opts.truncated ?? false,
  });
}

function makeCtx(sandboxRunner?: ScriptSandboxRunner, enabled = true): AgentToolContext {
  return {
    db: handle.db,
    config: {
      ...testConfig,
      dataDir: root,
      codeAnalysisEnabled: enabled,
      skillSandboxUrl: "http://127.0.0.1:8090",
    },
    pools: new PoolRegistry(),
    artifacts,
    ...(sandboxRunner ? { sandboxRunner } : {}),
    userId,
    conversationId,
    datasourceId,
    sourceKind: "datasource",
    runId,
    skillsDir: path.join(root, "skills", conversationId),
  };
}

function execTool(ctx: AgentToolContext, callId: string, params: PythonAnalyzeParams) {
  return createPythonAnalyzeTool(ctx).execute(callId, params, undefined, undefined, ctx as never);
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-py-analyze-"));
  handle = createDb(path.join(root, "test.db"));
  migrateDb(handle.db);
  artifacts = new ArtifactStore(handle.db, path.join(root, "artifacts"));
  await artifacts.init();

  userId = randomUUID();
  otherUserId = randomUUID();
  insertUser(handle.db, {
    id: userId,
    username: "analyst",
    passwordHash: await hashPassword("pass-1"),
    role: "user",
    createdAt: Date.now(),
  });
  insertUser(handle.db, {
    id: otherUserId,
    username: "other",
    passwordHash: await hashPassword("pass-2"),
    role: "user",
    createdAt: Date.now(),
  });

  const role = createRole(handle.db, {
    name: "code-analyst",
    permissions: ["chat.use", "analysis.code.run"],
  });
  setUserRoles(handle.db, userId, [role.id]);

  deptAId = createDepartment(handle.db, { name: "部门A", code: "DEPT_A" }).id;
  deptBId = createDepartment(handle.db, { name: "部门B", code: "DEPT_B" }).id;
  setUserDepartments(handle.db, userId, [deptAId], deptAId);

  datasourceId = randomUUID();
  insertDatasource(handle.db, {
    id: datasourceId,
    name: "sales",
    type: "mysql",
    host: "127.0.0.1",
    port: 3306,
    database: "sales",
    username: "ro",
    passwordCipher: "cipher",
    createdBy: userId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  conversationId = createConversation(handle.db, { userId, datasourceId }).id;
  otherConversationId = createConversation(handle.db, { userId, datasourceId }).id;
  runId = createRun(handle.db, { conversationId, userId }).id;
});

afterEach(() => {
  handle.sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("python_analyze tool", () => {
  it("executes code, persists derived result & PNG image artifacts, and records full code audit", async () => {
    const priorRun = createRun(handle.db, { conversationId, userId }).id;
    const inputMeta = await createResultArtifact({
      ownerId: userId,
      convId: conversationId,
      targetRunId: priorRun,
      rows: [
        [1, 2],
        [2, 4],
      ],
    });

    const runner = new FakeSandboxRunner();
    const ctx = makeCtx(runner);
    const code = "import pandas as pd\nprint('corr=0.91')\n";
    const res = await execTool(ctx, "call-1", {
      title: "相关性分析",
      code,
      inputs: [{ alias: "raw", artifactId: inputMeta.id }],
    });

    expect(res.isError).toBeUndefined();
    expect(runner.calls).toHaveLength(1);
    expect(res.details.artifactId).toBeTruthy();
    expect(res.details.images).toHaveLength(1);
    const imgId = res.details.images![0]!.artifactId;
    const loadedImg = await artifacts.readImage(imgId);
    expect(loadedImg?.meta.kind).toBe("image");
    expect(loadedImg?.buffer.equals(Buffer.from(VALID_PNG_BASE64, "base64"))).toBe(true);

    const audits = handle.db
      .select()
      .from(queryAudit)
      .all()
      .filter((r) => r.action === "code_analysis_run");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.status).toBe("ok");
    expect(audits[0]!.sqlText).toBe(code.trim());
    expect(audits[0]!.detailJson).toContain(imgId);
  });

  it("enforces fail-closed governance: disabled flag, missing RBAC permission, invalid PNG output, and timeout audit", async () => {
    const runner = new FakeSandboxRunner();

    // 1. Disabled
    const rDisabled = await execTool(makeCtx(runner, false), "c1", {
      code: "print(1)",
    });
    expect(rDisabled.isError).toBe(true);
    expect(rDisabled.details.code).toBe("CODE_ANALYSIS_DISABLED");

    // 2. Missing RBAC permission on live DB re-check
    const noCodeRole = createRole(handle.db, {
      name: "no-code",
      permissions: ["chat.use"],
    });
    setUserRoles(handle.db, userId, [noCodeRole.id]);
    const rForbidden = await execTool(makeCtx(runner, true), "c2", {
      code: "print(1)",
    });
    expect(rForbidden.isError).toBe(true);
    expect(rForbidden.details.code).toBe("FORBIDDEN");
    expect(runner.calls).toHaveLength(0);

    // Restore permission and test invalid PNG rejection
    const role = createRole(handle.db, {
      name: "code-analyst-2",
      permissions: ["chat.use", "analysis.code.run"],
    });
    setUserRoles(handle.db, userId, [role.id]);

    runner.nextResult = {
      status: "ok",
      exitCode: 0,
      durationMs: 12,
      stdout: "",
      stderr: "",
      images: [
        {
          filename: "bad.png",
          title: "假图片",
          mimeType: "image/png",
          dataBase64: Buffer.from("not-a-png").toString("base64"),
          sizeBytes: 9,
        },
      ],
    };
    const rBadImg = await execTool(makeCtx(runner, true), "c3", {
      code: "print(1)",
    });
    expect(rBadImg.isError).toBe(true);
    expect(rBadImg.details.code).toBe("INVALID_SCRIPT_OUTPUT");

    // Timeout
    runner.nextError = new SandboxError("SANDBOX_TIMEOUT", "超时");
    const rTimeout = await execTool(makeCtx(runner, true), "c4", {
      code: "while True: pass",
    });
    expect(rTimeout.isError).toBe(true);
    expect(rTimeout.details.status).toBe("timeout");
  });

  it("enforces cross-user/cross-conversation checks and inherits scopeSnapshot", async () => {
    const runner = new FakeSandboxRunner();
    const ctx = makeCtx(runner, true);

    const otherConvRun = createRun(handle.db, {
      conversationId: otherConversationId,
      userId,
    }).id;
    const otherConvArtifact = await createResultArtifact({
      ownerId: userId,
      convId: otherConversationId,
      targetRunId: otherConvRun,
      rows: [[1, 2]],
    });
    const rForeignConv = await execTool(ctx, "f1", {
      code: "print(1)",
      inputs: [{ alias: "raw", artifactId: otherConvArtifact.id }],
    });
    expect(rForeignConv.isError).toBe(true);
    expect(rForeignConv.details.code).toBe("ARTIFACT_NOT_FOUND");

    // Enable data scope
    handle.sqlite
      .prepare("update datasources set data_scope_mode = 'enabled' where id = ?")
      .run(datasourceId);
    const scopedPriorRun = createRun(handle.db, { conversationId, userId }).id;
    saveRunScopeSnapshot(
      handle.db,
      scopedPriorRun,
      JSON.stringify({
        v: 1,
        datasourceId,
        departments: [deptAId],
        scopedTables: ["orders"],
        policyHash: "p1",
      }),
    );
    const scopedArtifact = await createResultArtifact({
      ownerId: userId,
      convId: conversationId,
      targetRunId: scopedPriorRun,
      rows: [[3, 6]],
    });

    const okScoped = await execTool(ctx, "s1", {
      code: "print(1)",
      inputs: [{ alias: "raw", artifactId: scopedArtifact.id }],
    });
    expect(okScoped.isError).toBeUndefined();
    const updatedRun = findRun(handle.db, runId);
    expect(JSON.parse(updatedRun!.scopeSnapshot!)).toMatchObject({
      v: 1,
      datasourceId,
      departments: [deptAId],
    });
    expect(artifactRunVisible(handle.db, runId, false)).toBe(true);

    // Move user out of deptA -> inherited output becomes invisible
    setUserDepartments(handle.db, userId, [deptBId], deptBId);
    expect(artifactRunVisible(handle.db, runId, false)).toBe(false);
  });

  it("attaches truncatedInputs metadata and warnings when input result was truncated", async () => {
    const runner = new FakeSandboxRunner();
    const ctx = makeCtx(runner, true);
    const truncatedInput = await createResultArtifact({
      ownerId: userId,
      convId: conversationId,
      targetRunId: createRun(handle.db, { conversationId, userId }).id,
      rows: [
        [1, 10],
        [2, 20],
      ],
      truncated: true,
    });

    const result = await execTool(ctx, "t1", {
      title: "截断样本告警校验",
      code: "print('ok')",
      inputs: [{ alias: "sample", artifactId: truncatedInput.id }],
    });

    expect(result.isError).toBeUndefined();
    expect(runner.calls[0]?.inputs[0]?.truncated).toBe(true);
    const firstBlock = result.content[0];
    const parsed = JSON.parse(firstBlock && firstBlock.type === "text" ? firstBlock.text : "{}") as {
      truncatedInputs?: Array<{ alias: string; artifactId: string; rowCount: number }>;
      warnings?: string[];
    };
    expect(parsed.truncatedInputs).toEqual([
      { alias: "sample", artifactId: truncatedInput.id, rowCount: 2 },
    ]);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings?.[0]).toContain("截断");
    expect(parsed.warnings?.[0]).toContain("db_query");
  });

  it("mounts raw conversation Excel files via fileId, records file:<id> in audit, and denies foreign or datasource sessions", async () => {
    const fileConvId = createConversation(handle.db, {
      userId,
      sourceKind: "file",
      datasourceId: null,
    }).id;
    const fileRunId = createRun(handle.db, { conversationId: fileConvId, userId }).id;
    const fileId = randomUUID();
    const rawBuf = Buffer.from("PK\x03\x04dummy-xlsx-bytes");
    insertConversationFile(handle.db, {
      id: fileId,
      conversationId: fileConvId,
      userId,
      fileName: "帆软报表.xlsx",
      fileType: "xlsx",
      sizeBytes: rawBuf.length,
      headerRow: 1,
      tableCount: 1,
      rowCount: 10,
    });
    await writeConversationRawFile({
      dataDir: root,
      conversationId: fileConvId,
      fileId,
      fileType: "xlsx",
      buffer: rawBuf,
      profile: {
        fileName: "帆软报表.xlsx",
        fileType: "xlsx",
        complexity: "complex",
        complexityReasons: ["存在多级/跨行跨列合并表头"],
        sheetCount: 1,
        hiddenSheetCount: 0,
        sheets: [],
      },
    });

    const runner = new FakeSandboxRunner();
    const fileCtx: AgentToolContext = {
      ...makeCtx(runner, true),
      conversationId: fileConvId,
      datasourceId: null,
      sourceKind: "file",
      runId: fileRunId,
    };

    const res = await execTool(fileCtx, "f-mount", {
      title: "清洗帆软报表",
      code: "print('cleaned')",
      inputs: [{ alias: "raw", fileId }],
    });
    expect(res.isError).toBeUndefined();
    expect(runner.calls[0]?.rawFiles).toEqual([
      {
        alias: "raw",
        originalFileName: "帆软报表.xlsx",
        fileType: "xlsx",
        sizeBytes: rawBuf.length,
        dataBase64: rawBuf.toString("base64"),
      },
    ]);
    const audits = handle.db
      .select()
      .from(queryAudit)
      .all()
      .filter((r) => r.conversationId === fileConvId && r.action === "code_analysis_run");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.detailJson).toContain(`file:${fileId}`);

    // Datasource session cannot mount fileId
    const dsRes = await execTool(makeCtx(runner, true), "f-ds", {
      code: "print(1)",
      inputs: [{ alias: "raw", fileId }],
    });
    expect(dsRes.isError).toBe(true);
    expect(dsRes.details.code).toBe("FILE_NOT_FOUND");

    // Foreign user cannot mount fileId
    const foreignRes = await execTool(
      { ...fileCtx, userId: otherUserId },
      "f-other",
      { code: "print(1)", inputs: [{ alias: "raw", fileId }] },
    );
    expect(foreignRes.isError).toBe(true);
    expect(foreignRes.details.code).toBe("FORBIDDEN");

    // Missing raw file on disk returns RAW_FILE_NOT_FOUND
    fs.rmSync(path.join(root, "files", fileConvId, "raw"), { recursive: true, force: true });
    const missingRes = await execTool(fileCtx, "f-missing", {
      code: "print(1)",
      inputs: [{ alias: "raw", fileId }],
    });
    expect(missingRes.isError).toBe(true);
    expect(missingRes.details.code).toBe("RAW_FILE_NOT_FOUND");
  });
});
