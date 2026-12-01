import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { deriveSecretKey, encryptSecret } from "../src/agent/datasource/crypto.js";
import type { SchemaSnapshot } from "../src/agent/datasource/introspect.js";
import type { PoolRegistry } from "../src/agent/datasource/pool.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { hashPassword } from "../src/auth/password.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { upsertRunFeedback } from "../src/db/repositories/run-feedback.js";
import { saveSchema } from "../src/db/repositories/schema-cache.js";
import { insertSemanticMetric } from "../src/db/repositories/semantic-layer.js";
import { insertSqlExample } from "../src/db/repositories/sql-examples.js";
import { insertUser } from "../src/db/repositories/users.js";
import { runs } from "../src/db/schema.js";
import { recordAudit } from "../src/services/audit.js";
import type {
  BenchmarkAgentRunInput,
  BenchmarkAgentRunOutput,
} from "../src/services/datasource-benchmark.js";
import {
  computeReadinessCheckup,
  getDatasourceHealthOverview,
} from "../src/services/datasource-health.js";
import {
  buildColumnCommentDdl,
  buildTableCommentDdl,
} from "../src/services/datasource-health-assist.js";
import { buildSemanticBlock } from "../src/services/semantic-layer.js";
import { testConfig } from "./helpers/config.js";

let tmpDir: string;
let db: Db;
let closeDb: () => void;
let adminId: string;
let adminCookie: string;
let memberCookie: string;
let datasourceId: string;

function makeFakePoolRegistry(
  handler: (sql: string) => {
    columns?: Array<{ name: string }>;
    rows?: unknown[][];
    error?: Error;
  },
): PoolRegistry {
  const pool = {
    async getConnection() {
      return {
        query(input: unknown) {
          if (typeof input === "string") return Promise.resolve([{}, []]);
          const sql = (input as { sql: string }).sql;
          const listeners = new Map<string, (value: unknown) => void>();
          return {
            on(event: string, listener: (value: unknown) => void) {
              listeners.set(event, listener);
              return this;
            },
            stream() {
              const out = handler(sql);
              if (out.error) {
                const err = out.error;
                return {
                  [Symbol.asyncIterator]() {
                    return {
                      async next() {
                        throw err;
                      },
                    };
                  },
                };
              }
              listeners.get("fields")?.(out.columns ?? [{ name: "val" }]);
              const rows = out.rows ?? [[100]];
              return (async function* okRows() {
                for (const row of rows) yield row;
              })();
            },
          };
        },
        destroy() {},
        release() {},
      };
    },
  };
  return {
    get: () => ({ mysql: pool }),
    closeAll: async () => {},
  } as unknown as PoolRegistry;
}

function seedSchema(dsId: string, tables: SchemaSnapshot["tables"]): void {
  saveSchema(db, dsId, {
    tables,
    refreshedAt: Date.now(),
  });
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-health-test-"));
  const handle = createDb(path.join(tmpDir, "app.db"));
  db = handle.db;
  closeDb = () => handle.sqlite.close();
  migrateDb(db);

  const hash = await hashPassword("secret");
  const now = Date.now();
  const admin = insertUser(db, {
    id: randomUUID(),
    username: "root",
    passwordHash: hash,
    role: "admin",
    createdAt: now,
  });
  const member = insertUser(db, {
    id: randomUUID(),
    username: "alice",
    passwordHash: hash,
    role: "user",
    createdAt: now,
  });
  adminId = admin.id;

  datasourceId = randomUUID();
  insertDatasource(db, {
    id: datasourceId,
    name: "订单中心",
    type: "mysql",
    host: "127.0.0.1",
    port: 3306,
    database: "orders_db",
    username: "ro",
    passwordCipher: encryptSecret("ro-pass", deriveSecretKey(testConfig.appSecret)),
    sslMode: "disable",
    readOnlyVerified: 1,
    createdBy: admin.id,
    createdAt: now,
    updatedAt: now,
  });

  const signer = createSessionSigner(testConfig.appSecret);
  adminCookie = await signer.sign({ sub: admin.id, username: admin.username, role: admin.role });
  memberCookie = await signer.sign({ sub: member.id, username: member.username, role: member.role });
});

afterEach(async () => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("datasource health & readiness checkup", () => {
  it("detects missing comments, orphan tables, coded columns, multi-time columns, and soft deletes", () => {
    seedSchema(datasourceId, [
      {
        schema: "orders_db",
        name: "orders",
        comment: null,
        rowEstimate: 1000,
        primaryKey: ["id"],
        indexes: [],
        foreignKeys: [],
        columns: [
          { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: "ID" },
          { name: "status", type: "tinyint", nullable: false, defaultValue: null, comment: null },
          { name: "created_at", type: "datetime", nullable: false, defaultValue: null, comment: null },
          { name: "paid_at", type: "datetime", nullable: true, defaultValue: null, comment: null },
          { name: "is_deleted", type: "tinyint", nullable: false, defaultValue: "0", comment: null },
        ],
      },
      {
        schema: "orders_db",
        name: "customers",
        comment: "客户表",
        rowEstimate: 200,
        primaryKey: ["id"],
        indexes: [],
        foreignKeys: [],
        columns: [
          { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: "客户ID" },
          { name: "name", type: "varchar(64)", nullable: false, defaultValue: null, comment: "名称" },
        ],
      },
    ]);

    const report = computeReadinessCheckup(db, datasourceId);
    expect(report.schemaAvailable).toBe(true);
    expect(report.score).toBeLessThan(65);
    expect(report.issues.some((i) => i.category === "relations" && i.affectedTables.includes("orders"))).toBe(true);
    expect(report.issues.some((i) => i.category === "ambiguity" && i.title.includes("编码/状态"))).toBe(true);
    expect(report.issues.some((i) => i.category === "ambiguity" && i.title.includes("多个时间字段"))).toBe(true);
    expect(report.issues.some((i) => i.category === "ambiguity" && i.title.includes("软删除"))).toBe(true);
  });

  it("aggregates runtime first-pass SQL rate and empty-result rate while excluding benchmark audits", async () => {
    const now = Date.now();
    const conv = createConversation(db, {
      userId: adminId,
      datasourceId,
      title: "健康测试会话",
    });

    const run1 = randomUUID();
    const run2 = randomUUID();
    db.insert(runs)
      .values([
        { id: run1, conversationId: conv.id, userId: adminId, status: "ok", createdAt: now - 1000 },
        { id: run2, conversationId: conv.id, userId: adminId, status: "ok", createdAt: now - 500 },
      ])
      .run();

    // Run 1: first SQL ok with 3 rows (first-pass success).
    recordAudit(db, {
      runId: run1,
      conversationId: conv.id,
      userId: adminId,
      datasourceId,
      action: "query",
      sqlText: "SELECT id FROM orders LIMIT 10",
      status: "ok",
      rowCount: 3,
    });
    // Run 2: first SQL errored, second SQL ok with 0 rows (retry + empty result).
    recordAudit(db, {
      runId: run2,
      conversationId: conv.id,
      userId: adminId,
      datasourceId,
      action: "query",
      sqlText: "SELECT bad_col FROM orders LIMIT 10",
      status: "error",
      errorMessage: "unknown column",
    });
    await new Promise((r) => setTimeout(r, 5));
    recordAudit(db, {
      runId: run2,
      conversationId: conv.id,
      userId: adminId,
      datasourceId,
      action: "query",
      sqlText: "SELECT id FROM orders WHERE status = 99 LIMIT 10",
      status: "ok",
      rowCount: 0,
    });
    // Benchmark / preview audit rows (runId = null and runId = "") must NOT pollute runtime stats.
    recordAudit(db, {
      runId: null,
      conversationId: null,
      userId: adminId,
      datasourceId,
      action: "query",
      sqlText: "SELECT 1 LIMIT 1",
      status: "error",
      errorMessage: "benchmark preview",
    });
    recordAudit(db, {
      runId: "",
      conversationId: "benchmark-eval",
      userId: adminId,
      datasourceId,
      action: "query",
      sqlText: "SELECT 1 LIMIT 1",
      status: "ok",
      rowCount: 1,
    });

    upsertRunFeedback(db, { runId: run1, userId: adminId, rating: 1 });
    upsertRunFeedback(db, { runId: run2, userId: adminId, rating: -1, comment: "查出来是空的" });

    const overview = getDatasourceHealthOverview(db, datasourceId, 7, Date.now() + 100);
    expect(overview.runtime.runs.total).toBe(2);
    expect(overview.runtime.queries.total).toBe(3);
    expect(overview.runtime.queries.ok).toBe(2);
    expect(overview.runtime.queries.emptyResultCount).toBe(1);
    expect(overview.runtime.queries.emptyResultRate).toBeCloseTo(0.5);
    expect(overview.runtime.queries.firstPassSqlRate).toBeCloseTo(0.5);
    expect(overview.runtime.queries.avgSqlPerRun).toBeCloseTo(1.5);
    expect(overview.runtime.feedback.positive).toBe(1);
    expect(overview.runtime.feedback.negative).toBe(1);
    expect(overview.runtime.feedback.pendingNegative).toBe(1);
  });

  it("isolates same-source SQL examples in buildSemanticBlock to prevent leakage", () => {
    const ex1 = insertSqlExample(db, {
      datasourceId,
      question: "统计上月成交总额",
      sqlText: "SELECT SUM(pay_amount) FROM orders LIMIT 10",
      tables: ["orders"],
      source: "feedback_fix",
      sourceRunId: "run-leak-1",
    });
    const ex2 = insertSqlExample(db, {
      datasourceId,
      question: "统计活跃客户数",
      sqlText: "SELECT COUNT(*) FROM customers LIMIT 10",
      tables: ["customers"],
      source: "manual",
    });

    const full = buildSemanticBlock({
      db,
      datasourceId,
      userId: adminId,
      query: "统计上月成交总额和活跃客户数",
    });
    expect(full.examples.map((e) => e.id)).toContain(ex1.id);
    expect(full.examples.map((e) => e.id)).toContain(ex2.id);

    const isolated = buildSemanticBlock({
      db,
      datasourceId,
      userId: adminId,
      query: "统计上月成交总额和活跃客户数",
      excludeExampleIds: [ex1.id],
    });
    expect(isolated.examples.map((e) => e.id)).not.toContain(ex1.id);
    expect(isolated.examples.map((e) => e.id)).toContain(ex2.id);

    const isolatedByRun = buildSemanticBlock({
      db,
      datasourceId,
      userId: adminId,
      query: "统计上月成交总额和活跃客户数",
      excludeSourceRunIds: ["run-leak-1"],
    });
    expect(isolatedByRun.examples.map((e) => e.id)).not.toContain(ex1.id);
  });
});

describe("datasource benchmark & flywheel routes", () => {
  it("generates zero-SQL candidates, refines with plain Chinese, verifies, and enforces admin permission", async () => {
    seedSchema(datasourceId, [
      {
        schema: "orders_db",
        name: "orders",
        comment: "订单表",
        rowEstimate: 500,
        primaryKey: ["id"],
        indexes: [],
        foreignKeys: [],
        columns: [
          { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: "ID" },
          { name: "channel", type: "varchar(32)", nullable: false, defaultValue: null, comment: "渠道" },
          { name: "amount_cents", type: "bigint", nullable: false, defaultValue: null, comment: "金额(分)" },
          { name: "is_test", type: "tinyint", nullable: false, defaultValue: "0", comment: "测试单" },
        ],
      },
    ]);

    const pools = makeFakePoolRegistry((sql) => {
      if (sql.includes("amount_cents / 100")) {
        return {
          columns: [{ name: "channel" }, { name: "gmv_yuan" }],
          rows: [["app", 1200], ["web", 800]],
        };
      }
      return {
        columns: [{ name: "channel" }, { name: "total" }],
        rows: [["app", 120000], ["web", 80000]],
      };
    });

    const app = await buildApp({
      config: { ...testConfig, dataDir: tmpDir },
      db,
      pools,
      enableRateLimit: false,
      benchmarkLlmGenerator: async ({ systemPrompt }) => {
        if (systemPrompt.includes("纠偏助手")) {
          return JSON.stringify({
            question: "各渠道的成交总额（元）是多少？",
            referenceSql:
              "SELECT channel, SUM(amount_cents / 100) AS gmv_yuan FROM orders WHERE is_test = 0 GROUP BY channel LIMIT 50",
            explanation: "按渠道统计非测试订单金额，并将分换算为元。",
            category: "ranking",
            ordered: false,
          });
        }
        return JSON.stringify({
          cases: [
            {
              question: "各渠道的订单金额总和是多少？",
              referenceSql: "SELECT channel, SUM(amount_cents) AS total FROM orders GROUP BY channel LIMIT 50",
              explanation: "汇总订单表各渠道的原始金额。",
              category: "summary",
              ordered: false,
            },
            {
              question: "危险语句测试",
              referenceSql: "DELETE FROM orders",
              explanation: "应被守卫跳过",
              category: "other",
              ordered: false,
            },
          ],
        });
      },
    });

    try {
      // Non-admin is forbidden.
      const forbidden = await app.inject({
        method: "GET",
        url: `/api/admin/datasources/${datasourceId}/health`,
        cookies: { dc_session: memberCookie },
      });
      expect(forbidden.statusCode).toBe(403);

      // Generate candidates: unsafe DELETE is skipped, safe SELECT returns real preview.
      const genRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/benchmarks/generate`,
        cookies: { dc_session: adminCookie },
        payload: { count: 5 },
      });
      expect(genRes.statusCode).toBe(201);
      const genBody = genRes.json() as {
        created: Array<{ id: string; status: string; lastPreview: { rows: unknown[][] } }>;
        skipped: number;
      };
      expect(genBody.created).toHaveLength(1);
      expect(genBody.skipped).toBe(1);
      expect(genBody.created[0]!.status).toBe("draft");
      expect(genBody.created[0]!.lastPreview.rows).toEqual([["app", 120000], ["web", 80000]]);

      const bmId = genBody.created[0]!.id;

      // Refine using natural language without editing SQL.
      const refineRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/benchmarks/${bmId}/refine`,
        cookies: { dc_session: adminCookie },
        payload: { instruction: "金额单位是分要除以 100，并且排除测试单" },
      });
      expect(refineRes.statusCode).toBe(200);
      const refineBody = refineRes.json() as {
        benchmark: { referenceSql: string; explanation: string };
        preview: { rows: unknown[][] };
      };
      expect(refineBody.benchmark.referenceSql).toContain("amount_cents / 100");
      expect(refineBody.preview.rows).toEqual([["app", 1200], ["web", 800]]);

      // Verify draft -> verified.
      const verifyRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/benchmarks/${bmId}/verify`,
        cookies: { dc_session: adminCookie },
        payload: {},
      });
      expect(verifyRes.statusCode).toBe(200);
      expect((verifyRes.json() as { benchmark: { status: string } }).benchmark.status).toBe("verified");
    } finally {
      await app.close();
    }
  });

  it("runs online evals with diff tracking, drift scanning, concurrency 409, and flywheel dual-promotion", async () => {
    seedSchema(datasourceId, [
      {
        schema: "orders_db",
        name: "orders",
        comment: "订单表",
        rowEstimate: 500,
        primaryKey: ["id"],
        indexes: [],
        foreignKeys: [],
        columns: [
          { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: "ID" },
          { name: "pay_amount", type: "decimal(10,2)", nullable: false, defaultValue: null, comment: "实付" },
        ],
      },
    ]);

    let failLegacyTable = false;
    let round = 1;
    let releaseSlowAgent: (() => void) | null = null;

    const pools = makeFakePoolRegistry((sql) => {
      if (sql.includes("legacy_table")) {
        if (failLegacyTable) {
          return { error: new Error("Table 'orders_db.legacy_table' doesn't exist") };
        }
        return { columns: [{ name: "cnt" }], rows: [[5]] };
      }
      if (sql.includes("wrong_sum")) {
        return { columns: [{ name: "total" }], rows: [[999]] };
      }
      if (sql.includes("orders")) {
        return { columns: [{ name: "total" }], rows: [[500]] };
      }
      return { columns: [{ name: "v" }], rows: [[1]] };
    });

    const recordedAgentInputs: BenchmarkAgentRunInput[] = [];
    const agentRunner = async (input: BenchmarkAgentRunInput): Promise<BenchmarkAgentRunOutput> => {
      recordedAgentInputs.push(input);
      if (input.question.includes("卡住测试")) {
        await new Promise<void>((resolve) => {
          releaseSlowAgent = resolve;
        });
      }
      if (input.question.includes("实际支付总金额")) {
        // Round 1 fails (wrong_sum -> 999 != 500); Round 2 succeeds (orders -> 500 == 500)!
        return {
          sql:
            round === 1
              ? "SELECT SUM(pay_amount) AS wrong_sum FROM orders LIMIT 10"
              : "SELECT SUM(pay_amount) AS total FROM orders LIMIT 10",
          durationMs: 12,
          modelId: "test-provider::model-a",
        };
      }
      return {
        sql: "SELECT COUNT(*) AS cnt FROM legacy_table LIMIT 10",
        durationMs: 8,
        modelId: "test-provider::model-a",
      };
    };

    const app = await buildApp({
      config: { ...testConfig, dataDir: tmpDir },
      db,
      pools,
      enableRateLimit: false,
      benchmarkLlmGenerator: async () =>
        JSON.stringify({
          question: "请统计订单实际支付总金额",
          explanation: "统计 orders 表的 pay_amount 合计",
        }),
      benchmarkAgentRunner: agentRunner,
    });

    try {
      // Flywheel dual promotion: feedback -> sql_example + verified benchmark with anti-leakage linkage.
      const dualRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/semantic/examples`,
        cookies: { dc_session: adminCookie },
        payload: {
          question: "统计订单总实付金额",
          sqlText: "SELECT SUM(pay_amount) AS total FROM orders LIMIT 10",
          notes: "使用 pay_amount",
          source: "feedback_fix",
          sourceRunId: "run-fb-99",
          alsoAddBenchmark: true,
        },
      });
      expect(dualRes.statusCode).toBe(201);
      const dualBody = dualRes.json() as {
        example: { id: string };
        benchmark: { id: string; question: string; sourceExampleId: string; status: string };
      };
      expect(dualBody.benchmark.status).toBe("verified");
      expect(dualBody.benchmark.sourceExampleId).toBe(dualBody.example.id);
      expect(dualBody.benchmark.question).toBe("请统计订单实际支付总金额");

      // Also create a second verified benchmark on legacy_table and an enabled metric on legacy_table.
      insertSemanticMetric(db, {
        datasourceId,
        name: "旧表订单量",
        sqlExpression: "COUNT(*)",
        tableName: "legacy_table",
      });

      const bm2Res = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/benchmarks`,
        cookies: { dc_session: adminCookie },
        payload: {
          question: "旧表订单数量（卡住测试）",
          referenceSql: "SELECT COUNT(*) AS cnt FROM legacy_table LIMIT 10",
          status: "verified",
        },
      });
      expect(bm2Res.statusCode).toBe(201);

      // Round 1: start eval run; while running, starting another returns 409.
      const eval1Res = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/eval-runs`,
        cookies: { dc_session: adminCookie },
        payload: {},
      });
      expect(eval1Res.statusCode).toBe(202);
      const eval1Id = (eval1Res.json() as { evalRun: { id: string } }).evalRun.id;

      const conflictRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/eval-runs`,
        cookies: { dc_session: adminCookie },
        payload: {},
      });
      expect(conflictRes.statusCode).toBe(409);
      expect((conflictRes.json() as { error: { code: string } }).error.code).toBe(
        "EVAL_ALREADY_RUNNING",
      );

      // Wait briefly until slow agent hook is registered, then release it.
      for (let i = 0; i < 40 && !releaseSlowAgent; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
      }
      (releaseSlowAgent as (() => void) | null)?.();

      // Poll until round 1 completes.
      interface EvalDetailShape {
        evalRun: {
          status: string;
          passedCases: number;
          failedCases: number;
          driftedCases: number;
          improvedCount: number;
          regressedCount: number;
          passRate: number | null;
        };
        results: Array<{ status: string }>;
      }
      const pollEval = async (evalRunId: string): Promise<EvalDetailShape> => {
        for (let i = 0; i < 40; i += 1) {
          const res = await app.inject({
            method: "GET",
            url: `/api/admin/datasources/${datasourceId}/health/eval-runs/${evalRunId}`,
            cookies: { dc_session: adminCookie },
          });
          const body = res.json() as EvalDetailShape;
          if (body.evalRun.status === "completed") return body;
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error("eval run did not complete in time");
      };

      const eval1Detail = await pollEval(eval1Id);

      expect(eval1Detail.evalRun.status).toBe("completed");
      expect(eval1Detail.evalRun.passedCases).toBe(1);
      expect(eval1Detail.evalRun.failedCases).toBe(1);
      expect(eval1Detail.evalRun.passRate).toBeCloseTo(0.5);

      // Verify anti-leakage ids were passed to the agent for the dual-promoted benchmark!
      const dualAgentCall = recordedAgentInputs.find((i) => i.question.includes("实际支付总金额"));
      expect(dualAgentCall?.excludeExampleIds).toContain(dualBody.example.id);
      expect(dualAgentCall?.excludeSourceRunIds).toContain("run-fb-99");

      // Add a metric so semantic revision hash becomes stale since round 1.
      insertSemanticMetric(db, {
        datasourceId,
        name: "实付GMV",
        sqlExpression: "SUM(pay_amount)",
        tableName: "orders",
      });

      const staleHealth = await app.inject({
        method: "GET",
        url: `/api/admin/datasources/${datasourceId}/health`,
        cookies: { dc_session: adminCookie },
      });
      expect((staleHealth.json() as { semanticStaleSinceLastEval: boolean }).semanticStaleSinceLastEval).toBe(
        true,
      );

      // Round 2: 总实付 now passes (+1 improved), legacy_table reference SQL errors (marked drifted + staleKnowledge).
      round = 2;
      failLegacyTable = true;
      releaseSlowAgent = null;

      const eval2Res = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/eval-runs`,
        cookies: { dc_session: adminCookie },
        payload: {},
      });
      expect(eval2Res.statusCode).toBe(202);
      const eval2Id = (eval2Res.json() as { evalRun: { id: string } }).evalRun.id;

      const eval2Detail = await pollEval(eval2Id);

      expect(eval2Detail.evalRun.status).toBe("completed");
      expect(eval2Detail.evalRun.passedCases).toBe(1);
      expect(eval2Detail.evalRun.failedCases).toBe(0);
      expect(eval2Detail.evalRun.driftedCases).toBe(1);
      expect(eval2Detail.evalRun.improvedCount).toBe(1);
      expect(eval2Detail.evalRun.regressedCount).toBe(0);
      expect(eval2Detail.evalRun.passRate).toBe(1);

      // Health overview now flags legacy_table metric as staleKnowledge due to drifted benchmark!
      const finalHealthRes = await app.inject({
        method: "GET",
        url: `/api/admin/datasources/${datasourceId}/health`,
        cookies: { dc_session: adminCookie },
      });
      const finalHealth = finalHealthRes.json() as {
        benchmarks: { drifted: number };
        staleKnowledge: { metrics: Array<{ label: string; affectedTables: string[] }> };
      };
      expect(finalHealth.benchmarks.drifted).toBe(1);
      expect(finalHealth.staleKnowledge.metrics.some((m) => m.label === "旧表订单量")).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("grades primary query across multi-SQL turns, skips LIMIT 0 probes, and tolerates extra columns", async () => {
    seedSchema(datasourceId, [
      {
        schema: "orders_db",
        name: "orders",
        comment: "订单表",
        rowEstimate: 500,
        primaryKey: ["id"],
        indexes: [],
        foreignKeys: [],
        columns: [
          { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: "ID" },
          { name: "channel", type: "varchar(32)", nullable: false, defaultValue: null, comment: "渠道" },
          { name: "pay_amount", type: "decimal(10,2)", nullable: false, defaultValue: null, comment: "实付" },
        ],
      },
    ]);

    const pools = makeFakePoolRegistry((sql) => {
      if (sql.includes("LIMIT 0")) {
        return { columns: [{ name: "id" }], rows: [] };
      }
      if (sql.includes("total_only")) {
        return { columns: [{ name: "total_only" }], rows: [[300]] };
      }
      if (sql.includes("extra_avg")) {
        return {
          columns: [{ name: "channel" }, { name: "gmv" }, { name: "extra_avg" }],
          rows: [["app", 200, 100], ["web", 100, 50]],
        };
      }
      return {
        columns: [{ name: "channel" }, { name: "gmv" }],
        rows: [["app", 200], ["web", 100]],
      };
    });

    const app = await buildApp({
      config: { ...testConfig, dataDir: tmpDir },
      db,
      pools,
      enableRateLimit: false,
      benchmarkAgentRunner: async () => ({
        sql: "SELECT id FROM orders LIMIT 0",
        candidateSqls: [
          "SELECT SUM(pay_amount) AS total_only FROM orders LIMIT 1",
          "SELECT channel, SUM(pay_amount) AS gmv, AVG(pay_amount) AS extra_avg FROM orders GROUP BY channel LIMIT 10",
        ],
        durationMs: 15,
        modelId: "test::model",
      }),
    });

    try {
      const bmRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/benchmarks`,
        cookies: { dc_session: adminCookie },
        payload: {
          question: "各渠道的实付成交总额是多少？",
          referenceSql: "SELECT channel, SUM(pay_amount) AS gmv FROM orders GROUP BY channel LIMIT 10",
          status: "verified",
        },
      });
      expect(bmRes.statusCode).toBe(201);

      const evalRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/eval-runs`,
        cookies: { dc_session: adminCookie },
        payload: {},
      });
      expect(evalRes.statusCode).toBe(202);
      const evalRunId = (evalRes.json() as { evalRun: { id: string } }).evalRun.id;

      interface MultiSqlEvalDetail {
        evalRun: { status: string; passedCases: number; failedCases: number; passRate: number | null };
        results: Array<{ status: string; generatedSql: string | null }>;
      }
      let detail: MultiSqlEvalDetail | null = null;
      for (let i = 0; i < 40; i += 1) {
        const res = await app.inject({
          method: "GET",
          url: `/api/admin/datasources/${datasourceId}/health/eval-runs/${evalRunId}`,
          cookies: { dc_session: adminCookie },
        });
        const body = res.json() as MultiSqlEvalDetail;
        if (body.evalRun.status === "completed") {
          detail = body;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }

      expect(detail?.evalRun.passedCases).toBe(1);
      expect(detail?.evalRun.failedCases).toBe(0);
      expect(detail?.evalRun.passRate).toBe(1);
      expect(detail?.results[0]?.generatedSql).toContain("extra_avg");
    } finally {
      await app.close();
    }
  });

  it("builds deterministic comment DDL and runs read-only AI readiness assist with sampling", async () => {
    const sampleTable = {
      schema: "public",
      name: "orders",
      comment: null,
      rowEstimate: 12000,
      primaryKey: ["id"],
      indexes: [],
      foreignKeys: [],
      columns: [
        { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: "主键" },
        {
          name: "order_status",
          type: "smallint",
          nullable: false,
          defaultValue: "0",
          comment: "1=已支付",
        },
        {
          name: "pay_channel",
          type: "varchar(32)",
          nullable: true,
          defaultValue: null,
          comment: null,
        },
        {
          name: "pay_amount",
          type: "decimal(10,2)",
          nullable: false,
          defaultValue: "0.00",
          comment: null,
        },
      ],
    };

    expect(buildTableCommentDdl("mysql", sampleTable, "核心订单'主表")).toBe(
      "ALTER TABLE `orders` COMMENT = '核心订单''主表';",
    );
    expect(buildColumnCommentDdl("mysql", sampleTable, sampleTable.columns[1]!, "10待支付 20已发货")).toBe(
      "ALTER TABLE `orders` MODIFY COLUMN `order_status` smallint NOT NULL DEFAULT 0 COMMENT '10待支付 20已发货';",
    );
    expect(buildColumnCommentDdl("postgres", sampleTable, sampleTable.columns[2]!, "支付渠道")).toBe(
      'COMMENT ON COLUMN "public"."orders"."pay_channel" IS \'支付渠道\';',
    );

    seedSchema(datasourceId, [sampleTable]);

    const sampledSqls: string[] = [];
    const pools = makeFakePoolRegistry((sql) => {
      sampledSqls.push(sql);
      if (sql.includes("GROUP BY") && sql.includes("order_status")) {
        return {
          columns: [{ name: "val" }, { name: "cnt" }],
          rows: [[10, 300], [20, 500], [50, 40]],
        };
      }
      if (sql.includes("GROUP BY") && sql.includes("pay_channel")) {
        return {
          columns: [{ name: "val" }, { name: "cnt" }],
          rows: [["alipay", 600], ["wechat", 240]],
        };
      }
      return {
        columns: [
          { name: "id" },
          { name: "order_status" },
          { name: "pay_channel" },
          { name: "pay_amount" },
        ],
        rows: [[1, 20, "alipay", "199.00"]],
      };
    });

    const seenPrompts: string[] = [];
    const app = await buildApp({
      config: { ...testConfig, dataDir: tmpDir },
      db,
      pools,
      enableRateLimit: false,
      benchmarkLlmGenerator: async ({ systemPrompt }) => {
        seenPrompts.push(systemPrompt);
        return JSON.stringify({
          summary: "orders 表存在注释与枚举不匹配，且缺少 pay_channel 注释",
          priorityNotes: ["优先核实 order_status 真实枚举 10/20/50"],
          commentMismatches: [
            {
              table: "orders",
              column: "order_status",
              issue: "注释写 1=已支付，但库中实际值为 10/20/50",
              suggestion: "核实业务码表后更新列注释",
            },
          ],
          tableSuggestions: [
            { table: "orders", suggestedComment: "商城订单主表", reason: "缺少表注释" },
          ],
          columnSuggestions: [
            {
              table: "orders",
              column: "pay_channel",
              suggestedComment: "支付渠道（alipay/wechat等）",
              reason: "根据采样补充枚举说明",
            },
            {
              table: "orders",
              column: "pay_amount",
              suggestedComment: "订单实付金额（元）",
              reason: "补充金额单位说明",
            },
          ],
          metricDrafts: [
            {
              name: "有效订单数",
              synonyms: ["成交订单"],
              description: "排除取消单(50)",
              sqlExpression: "COUNT(DISTINCT orders.id)",
              tableName: "orders",
              defaultFilters: ["orders.order_status <> 50"],
              timeColumn: null,
              unit: "笔",
              reason: "基于真实枚举值过滤取消单",
            },
          ],
          relationDrafts: [],
        });
      },
    });

    try {
      const forbidden = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/assist`,
        cookies: { dc_session: memberCookie },
        payload: { kind: "comments" },
      });
      expect(forbidden.statusCode).toBe(403);

      const commentsRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/assist`,
        cookies: { dc_session: adminCookie },
        payload: { kind: "comments", tables: ["orders"] },
      });
      expect(commentsRes.statusCode).toBe(200);
      const commentsBody = commentsRes.json() as {
        kind: string;
        analyzedTables: string[];
        commentMismatches: unknown[];
        tableSuggestions: Array<{ table: string }>;
        columnSuggestions: Array<{ column: string; ddl: string }>;
        metricDrafts: unknown[];
        relationDrafts: unknown[];
        combinedDdl: string | null;
      };
      expect(commentsBody.kind).toBe("comments");
      expect(commentsBody.analyzedTables).toEqual(["orders"]);
      expect(seenPrompts[0]).toContain("comments（补全表/列注释）");
      expect(sampledSqls.some((s) => s.includes("GROUP BY") && s.includes("order_status"))).toBe(true);
      expect(commentsBody.tableSuggestions.map((item) => item.table)).toEqual(["orders"]);
      expect(commentsBody.columnSuggestions.map((item) => item.column)).toEqual([
        "pay_channel",
        "pay_amount",
      ]);
      expect(commentsBody.columnSuggestions[0]?.ddl).toContain(
        "ALTER TABLE `orders` MODIFY COLUMN `pay_channel`",
      );
      expect(commentsBody.combinedDdl).toContain("ALTER TABLE `orders` COMMENT = '商城订单主表';");
      expect(commentsBody.commentMismatches).toEqual([]);
      expect(commentsBody.metricDrafts).toEqual([]);
      expect(commentsBody.relationDrafts).toEqual([]);

      const enumRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/assist`,
        cookies: { dc_session: adminCookie },
        payload: { kind: "enum_audit", tables: ["orders"] },
      });
      expect(enumRes.statusCode).toBe(200);
      const enumBody = enumRes.json() as {
        kind: string;
        commentMismatches: Array<{ column: string; observedValues: string[] }>;
        tableSuggestions: unknown[];
        columnSuggestions: Array<{ column: string }>;
        metricDrafts: unknown[];
        relationDrafts: unknown[];
      };
      expect(enumBody.kind).toBe("enum_audit");
      expect(seenPrompts[1]).toContain("enum_audit（核查编码与注释一致性）");
      expect(enumBody.commentMismatches[0]?.column).toBe("order_status");
      expect(enumBody.commentMismatches[0]?.observedValues[0]).toContain("10");
      expect(enumBody.tableSuggestions).toEqual([]);
      // Non-coded pay_amount is excluded in enum_audit mode; only coded pay_channel remains
      expect(enumBody.columnSuggestions.map((item) => item.column)).toEqual(["pay_channel"]);
      expect(enumBody.metricDrafts).toEqual([]);
      expect(enumBody.relationDrafts).toEqual([]);

      const metricsRes = await app.inject({
        method: "POST",
        url: `/api/admin/datasources/${datasourceId}/health/assist`,
        cookies: { dc_session: adminCookie },
        payload: { kind: "metrics", tables: ["orders"] },
      });
      expect(metricsRes.statusCode).toBe(200);
      const metricsBody = metricsRes.json() as {
        kind: string;
        commentMismatches: unknown[];
        tableSuggestions: unknown[];
        columnSuggestions: unknown[];
        metricDrafts: Array<{ name: string; defaultFilters: string[] }>;
        relationDrafts: unknown[];
        combinedDdl: string | null;
      };
      expect(metricsBody.kind).toBe("metrics");
      expect(seenPrompts[2]).toContain("metrics（推荐业务指标口径）");
      expect(metricsBody.metricDrafts[0]?.defaultFilters).toEqual(["orders.order_status <> 50"]);
      expect(metricsBody.commentMismatches).toEqual([]);
      expect(metricsBody.tableSuggestions).toEqual([]);
      expect(metricsBody.columnSuggestions).toEqual([]);
      expect(metricsBody.relationDrafts).toEqual([]);
      expect(metricsBody.combinedDdl).toBeNull();
    } finally {
      await app.close();
    }
  });
});
