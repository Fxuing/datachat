import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { createDepartment, setUserDepartments } from "../src/db/repositories/departments.js";
import { createRole, setUserRoles } from "../src/db/repositories/roles.js";
import { createRun, findRun, saveRunScopeSnapshot } from "../src/db/repositories/runs.js";
import { insertUser } from "../src/db/repositories/users.js";
import { queryAudit, skillFiles, skills } from "../src/db/schema.js";
import { hashPassword } from "../src/auth/password.js";
import { sha256Hex } from "../src/agent/skill-archive.js";
import type { SandboxExecuteRequest, SandboxExecuteResult, ScriptSandboxRunner } from "../src/agent/skill-sandbox.js";
import type { AgentToolContext } from "../src/agent/tools/context.js";
import { createRunSkillScriptTool, type RunSkillScriptParams } from "../src/agent/tools/run-skill-script.js";
import { PoolRegistry } from "../src/agent/datasource/pool.js";
import { ArtifactStore } from "../src/services/artifacts.js";
import { artifactRunVisible } from "../src/services/scope-access.js";
import { testConfig } from "./helpers/config.js";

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
    durationMs: 18,
    stdout: "ok",
    stderr: "",
    summary: { forecast: 120 },
    columns: [
      { name: "month", type: "string" },
      { name: "forecast", type: "number" },
    ],
    resultJsonl: '{"month":"2026-12","forecast":120}',
    truncated: false,
  };
  nextError: Error | null = null;

  async execute(request: SandboxExecuteRequest): Promise<SandboxExecuteResult> {
    this.calls.push(request);
    if (this.nextError) throw this.nextError;
    return this.nextResult;
  }
}

async function seedSkillScript(opts: {
  name?: string;
  relPath?: string;
  code?: string;
  approved?: boolean;
  isText?: boolean;
  scope?: "global" | "datasource";
  datasourceId?: string | null;
}) {
  const skillId = randomUUID();
  const now = Date.now();
  handle.db
    .insert(skills)
    .values({
      id: skillId,
      scope: opts.scope ?? "global",
      datasourceId: opts.datasourceId ?? null,
      name: opts.name ?? "forecast-pack",
      description: "预测包",
      content: "# 预测",
      enabled: 1,
      updatedBy: userId,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const buf = Buffer.from(opts.code ?? "print('hi')\n", "utf8");
  const hash = sha256Hex(buf);
  handle.db
    .insert(skillFiles)
    .values({
      id: randomUUID(),
      skillId,
      relPath: opts.relPath ?? "scripts/forecast.py",
      content: buf,
      sizeBytes: buf.length,
      isText: opts.isText === false ? 0 : 1,
      sha256: hash,
      approvedSha256: opts.approved ? hash : null,
      approvedBy: opts.approved ? "admin-1" : null,
      approvedAt: opts.approved ? now : null,
      updatedAt: now,
    })
    .run();

  return { skillId, hash };
}

async function createResultArtifact(opts: {
  ownerId: string;
  convId: string;
  targetRunId: string;
  rows: unknown[][];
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
      { name: "month", type: "string" },
      { name: "amount", type: "number" },
    ],
    rowCount: opts.rows.length,
    truncated: false,
  });
}

function makeCtx(sandboxRunner?: ScriptSandboxRunner, enabled = true): AgentToolContext {
  return {
    db: handle.db,
    config: {
      ...testConfig,
      dataDir: root,
      skillScriptsEnabled: enabled,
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

function execTool(
  ctx: AgentToolContext,
  callId: string,
  params: RunSkillScriptParams,
) {
  return createRunSkillScriptTool(ctx).execute(callId, params, undefined, undefined, ctx as never);
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-run-script-"));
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
    name: "script-runner",
    permissions: ["chat.use", "skill.use", "skill.script.run"],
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

describe("run_skill_script tool", () => {
  it("executes an approved Python script, creates output artifact, and writes redacted audit", async () => {
    const { hash } = await seedSkillScript({
      approved: true,
      code: "# secret marker: TOP_SECRET_SCRIPT_CODE\nprint('ok')\n",
    });
    const priorRun = createRun(handle.db, { conversationId, userId }).id;
    const inputMeta = await createResultArtifact({
      ownerId: userId,
      convId: conversationId,
      targetRunId: priorRun,
      rows: [["2026-10", 100]],
    });

    const runner = new FakeSandboxRunner();
    const ctx = makeCtx(runner);
    const res = await execTool(ctx, "call-1", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
      inputs: [{ alias: "history", artifactId: inputMeta.id }],
      params: { horizon: 1 },
    });

    expect(res.isError).toBeUndefined();
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]!.inputs[0]).toMatchObject({
      alias: "history",
      rowCount: 1,
      jsonl: '{"month":"2026-10","amount":100}',
    });
    expect(res.details.artifactId).toBeTruthy();
    expect(res.details.rowCount).toBe(1);
    expect(res.details.summary).toEqual({ forecast: 120 });

    const outRows: unknown[][] = [];
    for await (const row of artifacts.openRows(res.details.artifactId!)) {
      outRows.push(row);
    }
    expect(outRows).toEqual([["2026-12", 120]]);

    const audits = handle.db
      .select()
      .from(queryAudit)
      .all()
      .filter((r) => r.action === "skill_script_run");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.status).toBe("ok");
    expect(audits[0]!.detailJson).toContain(hash);
    expect(audits[0]!.detailJson).not.toContain("TOP_SECRET_SCRIPT_CODE");
    expect(audits[0]!.detailJson).not.toContain("2026-10");
  });

  it("enforces fail-closed governance: disabled sandbox, missing RBAC, unapproved, tampered, non-.py, traversal", async () => {
    const runner = new FakeSandboxRunner();
    const { skillId } = await seedSkillScript({ approved: false });

    // 1. Sandbox disabled
    const disabledCtx = makeCtx(runner, false);
    const r1 = await execTool(disabledCtx, "c1", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
    });
    expect(r1.isError).toBe(true);
    expect(r1.details.code).toBe("SANDBOX_DISABLED");

    // 2. Unapproved script
    const ctx = makeCtx(runner, true);
    const r2 = await execTool(ctx, "c2", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
    });
    expect(r2.isError).toBe(true);
    expect(r2.details.code).toBe("SCRIPT_NOT_APPROVED");

    // 3. Tampered script (approvedSha256 !== sha256)
    const tamperedBuf = Buffer.from("print('tampered')", "utf8");
    handle.db
      .update(skillFiles)
      .set({
        approvedSha256: "stale-hash",
        content: tamperedBuf,
        sha256: sha256Hex(tamperedBuf),
      })
      .where(eq(skillFiles.skillId, skillId))
      .run();
    const r3 = await execTool(ctx, "c3", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
    });
    expect(r3.isError).toBe(true);
    expect(r3.details.code).toBe("SCRIPT_NOT_APPROVED");

    // 4. Non-.py script & path traversal
    const r4 = await execTool(ctx, "c4", {
      skill: "forecast-pack",
      script: "scripts/run.sh",
    });
    expect(r4.isError).toBe(true);
    expect(r4.details.code).toBe("INVALID_SCRIPT");

    const r5 = await execTool(ctx, "c5", {
      skill: "forecast-pack",
      script: "../etc/passwd",
    });
    expect(r5.isError).toBe(true);
    expect(r5.details.code).toBe("INVALID_SCRIPT");

    // 5. Missing skill.script.run permission on live DB re-check
    const noScriptRole = createRole(handle.db, {
      name: "no-script",
      permissions: ["chat.use", "skill.use"],
    });
    setUserRoles(handle.db, userId, [noScriptRole.id]);
    const r6 = await execTool(ctx, "c6", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
    });
    expect(r6.isError).toBe(true);
    expect(r6.details.code).toBe("FORBIDDEN");
    expect(runner.calls).toHaveLength(0);
  });

  it("rejects cross-user, cross-conversation, wrong-kind, and scope-revoked input artifacts; inherits scopeSnapshot onto output artifact", async () => {
    await seedSkillScript({ approved: true });
    const runner = new FakeSandboxRunner();
    const ctx = makeCtx(runner, true);

    // Foreign user artifact
    const otherUserRun = createRun(handle.db, {
      conversationId: otherConversationId,
      userId: otherUserId,
    }).id;
    const foreignArtifact = await createResultArtifact({
      ownerId: otherUserId,
      convId: otherConversationId,
      targetRunId: otherUserRun,
      rows: [["x", 1]],
    });
    const resForeign = await execTool(ctx, "f1", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
      inputs: [{ alias: "a", artifactId: foreignArtifact.id }],
    });
    expect(resForeign.isError).toBe(true);
    expect(resForeign.details.code).toBe("ARTIFACT_NOT_FOUND");

    // Other conversation artifact owned by same user
    const otherConvRun = createRun(handle.db, {
      conversationId: otherConversationId,
      userId,
    }).id;
    const otherConvArtifact = await createResultArtifact({
      ownerId: userId,
      convId: otherConversationId,
      targetRunId: otherConvRun,
      rows: [["x", 1]],
    });
    const resOtherConv = await execTool(ctx, "f2", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
      inputs: [{ alias: "a", artifactId: otherConvArtifact.id }],
    });
    expect(resOtherConv.isError).toBe(true);
    expect(resOtherConv.details.code).toBe("ARTIFACT_NOT_FOUND");

    // Chart artifact rejected
    const chartMeta = artifacts.createChart({
      conversationId,
      userId,
      runId,
      columns: [],
      spec: { type: "bar" },
      rowCount: 1,
    });
    const resChart = await execTool(ctx, "f3", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
      inputs: [{ alias: "a", artifactId: chartMeta.id }],
    });
    expect(resChart.isError).toBe(true);
    expect(resChart.details.code).toBe("INVALID_ARTIFACT_KIND");

    // Enable data scope on datasource and test scope snapshot inheritance & post-move invisibility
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
      rows: [["2026-10", 50]],
    });

    const okScoped = await execTool(ctx, "s1", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
      inputs: [{ alias: "sales", artifactId: scopedArtifact.id }],
    });
    expect(okScoped.isError).toBeUndefined();
    expect(okScoped.details.artifactId).toBeTruthy();

    // Current run inherited deptAId snapshot
    const updatedRun = findRun(handle.db, runId);
    expect(JSON.parse(updatedRun!.scopeSnapshot!)).toMatchObject({
      v: 1,
      datasourceId,
      departments: [deptAId],
    });
    expect(artifactRunVisible(handle.db, runId, false)).toBe(true);

    // Move user from deptA to deptB -> both input and script output become invisible!
    setUserDepartments(handle.db, userId, [deptBId], deptBId);
    expect(artifactRunVisible(handle.db, runId, false)).toBe(false);

    const blockedAfterMove = await execTool(ctx, "s2", {
      skill: "forecast-pack",
      script: "scripts/forecast.py",
      inputs: [{ alias: "sales", artifactId: scopedArtifact.id }],
    });
    expect(blockedAfterMove.isError).toBe(true);
    expect(blockedAfterMove.details.code).toBe("ARTIFACT_NOT_FOUND");
  });
});
