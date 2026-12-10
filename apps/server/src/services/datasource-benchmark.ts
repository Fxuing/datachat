import {
  DefaultResourceLoader,
  SessionManager,
  createAgentSession,
  createEventBus,
  type ModelRuntime,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { DialectProfile } from "@datachat/datasource-sdk";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import type { PoolRegistry } from "../agent/datasource/pool.js";
import { findDatasource, type DatasourceRow } from "../db/repositories/datasources.js";
import { loadSchemaEntry, type SchemaCacheEntry } from "../db/repositories/schema-cache.js";
import {
  listSemanticMetrics,
  listSemanticRelations,
} from "../db/repositories/semantic-layer.js";
import {
  createEvalRun,
  findDatasourceBenchmark,
  findEvalRun,
  findRunningEvalRun,
  getPreviousBenchmarkStatuses,
  insertDatasourceBenchmark,
  insertEvalResult,
  listDatasourceBenchmarks,
  updateDatasourceBenchmark,
  updateEvalRun,
  type BenchmarkCategory,
  type BenchmarkPreviewSnapshot,
  type DatasourceBenchmarkDto,
  type DatasourceEvalResultDto,
  type DatasourceEvalRunDto,
  type EvalDiffSnapshot,
  type EvalResultStatus,
  type EvalRunTrigger,
} from "../db/repositories/datasource-benchmarks.js";
import { defaultDriverRegistry, type DriverRegistry } from "../drivers/registry.js";
import { guardSql } from "../agent/sql/guard.js";
import { collectTableNames } from "../agent/sql/scope.js";
import { renderSystemPrompt } from "../agent/prompt.js";
import {
  listChatModels,
  modelKey,
  resolveConversationModel,
} from "../agent/model-runtime.js";
import { createDbExplainTool } from "../agent/tools/db-explain.js";
import { createDbQueryTool, type DbQueryDetails } from "../agent/tools/db-query.js";
import { createDbSchemaTool } from "../agent/tools/db-schema.js";
import type { AgentToolContext } from "../agent/tools/context.js";
import { compareResultSets, normalizeValue, type QueryResultSet } from "../eval/compare.js";
import { enabledProviderIds } from "./llm-catalog.js";
import type { ArtifactStore } from "./artifacts.js";
import { runGuardedQuery } from "./query-service.js";
import { refreshDatasourceSchema } from "./schema-refresh.js";
import {
  computeSemanticRevisionHash,
  createSemanticExtension,
  hasEnabledSemanticEntries,
} from "./semantic-layer.js";
import {
  assistDatasourceReadiness,
  type ReadinessAssistKind,
  type ReadinessAssistResult,
} from "./datasource-health-assist.js";

const PREVIEW_MAX_ROWS = 50;
const PREVIEW_STORE_ROWS = 10;
const PREVIEW_TIMEOUT_MS = 10_000;
const EVAL_MAX_ROWS = 500;
const EVAL_TIMEOUT_MS = 15_000;

export class BenchmarkError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = "BenchmarkError";
  }
}

export type BenchmarkLlmGenerator = (input: {
  systemPrompt: string;
  userPrompt: string;
}) => Promise<string>;

export interface BenchmarkAgentRunInput {
  datasource: DatasourceRow;
  userId: string;
  question: string;
  excludeExampleIds: string[];
  excludeSourceRunIds: string[];
  modelId?: string;
  signal?: AbortSignal;
}

export interface BenchmarkAgentRunOutput {
  sql?: string;
  /** All guarded SQL queries executed during the run (newest-last or prioritized); used to avoid false negatives from follow-up summary/probing queries. */
  candidateSqls?: string[];
  error?: string;
  durationMs: number;
  modelId?: string;
}

export type BenchmarkAgentRunner = (
  input: BenchmarkAgentRunInput,
) => Promise<BenchmarkAgentRunOutput>;

export interface DatasourceBenchmarkServiceOptions {
  db: Db;
  config: AppConfig;
  pools: PoolRegistry;
  artifacts: ArtifactStore;
  drivers?: DriverRegistry;
  getModelRuntime?: () => Promise<ModelRuntime>;
  llmGenerator?: BenchmarkLlmGenerator;
  agentRunner?: BenchmarkAgentRunner;
}

interface GeneratedCandidateItem {
  question: string;
  referenceSql: string;
  explanation: string;
  category: BenchmarkCategory;
  ordered: boolean;
}

const VALID_CATEGORIES = new Set<BenchmarkCategory>([
  "summary",
  "ranking",
  "trend",
  "join",
  "filter",
  "metric",
  "other",
]);

function normalizeCategory(raw: unknown): BenchmarkCategory {
  if (typeof raw === "string" && VALID_CATEGORIES.has(raw as BenchmarkCategory)) {
    return raw as BenchmarkCategory;
  }
  return "other";
}

function compactSchemaForPrompt(entry: SchemaCacheEntry, dialect: string): string {
  const lines: string[] = [`方言: ${dialect}`];
  for (const table of entry.snapshot.tables.slice(0, 30)) {
    const tableDesc = table.comment ? ` (${table.comment})` : "";
    const cols = table.columns
      .slice(0, 25)
      .map((col) => `${col.name}:${col.type}${col.comment ? `[${col.comment}]` : ""}`)
      .join(", ");
    const fks =
      table.foreignKeys.length > 0
        ? ` | FK: ${table.foreignKeys
            .map((fk) => `${fk.columns.join(",")}->${fk.referencedTable}(${fk.referencedColumns.join(",")})`)
            .join("; ")}`
        : "";
    lines.push(`- ${table.name}${tableDesc}: ${cols}${fks}`);
  }
  return lines.join("\n");
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const match = cleaned.match(/\{[\s\S]*\}/)?.[0] ?? cleaned;
  try {
    const parsed = JSON.parse(match) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseGeneratedCandidates(raw: string): GeneratedCandidateItem[] {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  let rawItems: unknown[] = [];

  const obj = parseJsonObject(cleaned);
  if (obj && Array.isArray(obj.cases)) {
    rawItems = obj.cases;
  } else {
    const arrMatch = cleaned.match(/\[[\s\S]*\]/)?.[0];
    if (arrMatch) {
      try {
        const parsed = JSON.parse(arrMatch) as unknown;
        if (Array.isArray(parsed)) rawItems = parsed;
      } catch {
        return [];
      }
    }
  }

  const out: GeneratedCandidateItem[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const question = typeof record.question === "string" ? record.question.trim() : "";
    const referenceSql =
      typeof record.referenceSql === "string"
        ? record.referenceSql.trim()
        : typeof record.sql === "string"
          ? record.sql.trim()
          : "";
    const explanation =
      typeof record.explanation === "string" ? record.explanation.trim() : "";
    if (!question || !referenceSql) continue;
    out.push({
      question,
      referenceSql,
      explanation: explanation || "基于参考 SQL 执行核验口径",
      category: normalizeCategory(record.category),
      ordered: Boolean(record.ordered),
    });
  }
  return out;
}

const CHECKUP_GENERATION_SYSTEM_PROMPT = `你是 DataChat 的数据源初始化体检与金标出题专家。
给定数据库 Schema（表、列、注释、外键）和已配置语义层，请生成一批高质量、可实际执行、面向业务核验的“自然语言问题 + 只读参考 SQL + 给非技术人员看的大白话口径说明”。

要求：
1. 只使用给定 Schema 中真实存在的表名和字段名，严格遵循对应 SQL 方言（mysql 或 postgres），必须为单条 SELECT（可含 WITH），并带合理 LIMIT（<= 100）。
2. 题目覆盖多种类型：summary（汇总）、ranking（Top N 排行，请设置 ordered: true）、trend（按月/周趋势，请设置 ordered: true）、join（多表关联）、filter（状态/分类过滤）、metric（业务指标）。
3. 严禁题面与 SQL 自相矛盾，生成每道题前必须逐项自检：
   - 排序一致：若题面问“销量最高”，SQL 必须按销量字段 ORDER BY ... DESC；若题面问“销售额最高”，SQL 必须按销售额字段 ORDER BY ... DESC；
   - 条件一致：若题面写了“排除 X / X 之外 / 仅统计 Y”，SQL 的 WHERE 条件必须严格过滤；
   - 排行明确：所有 ranking 题必须在题面明确写出排序依据和条数（例如“按成交金额从高到低前 10 名”），并设 ordered: true 与对应 LIMIT N。
4. 消除口径歧义：若已配置语义层指标，优先围绕已配置指标出题并遵循其过滤口径；若某张表尚未配置指标且存在多个状态或时间字段，请在题面中明确写出采用哪个状态/时间口径（如“统计有支付时间的订单”），不要留模糊空间。
5. 尽量使用相对稳定的聚合窗口或全量历史切片，避免把“刚刚/今天实时分钟级数据”写进易漂移问题；若涉及时间分布，可按月汇总最近几个月或取已有数据全量趋势。
6. explanation 必须用非技术人员能看懂的大白话解释：查了哪张表、按什么字段筛选/关联、怎么汇总的、数字单位是什么。
7. 只输出 JSON，不要 Markdown 说明文字：
{
  "cases": [
    {
      "question": "各渠道的订单数与成交总额分别是多少（按成交总额从高到低排名前 10）？",
      "referenceSql": "SELECT channel, COUNT(*) AS order_count, SUM(amount) AS total_amount FROM orders GROUP BY channel ORDER BY total_amount DESC LIMIT 10",
      "explanation": "统计订单表中每个渠道的订单笔数和金额总和，按总金额从高到低取前 10。",
      "category": "ranking",
      "ordered": true
    }
  ]
}`;

const BENCHMARK_EVAL_EXTRA_INSTRUCTIONS = [
  "当前处于在线准确率回归评测模式，系统会直接比对你的主查询 SQL 结果集：",
  "1. 尽量用 1 条核心 SELECT 查询直接返回题目要求的维度与指标列，不要额外跑全平台总计占比、交叉验证或 `LIMIT 0` 探查字段等辅助查询。",
  "2. 只输出题目明确要求的列，避免随意增加均价、排名、占比等未要求的扩展列；如题目明确要求排名前 N，务必带上对应 ORDER BY 与 LIMIT N。",
].join("\n");

const LIMIT_ZERO_RE = /\bLIMIT\s+0\b/i;

function pickCandidateSqls(okSqls: string[], fallbackSql?: string): string[] {
  const nonZero = okSqls.filter((sql) => !LIMIT_ZERO_RE.test(sql));
  const pool = nonZero.length > 0 ? nonZero : okSqls;
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (let i = pool.length - 1; i >= 0; i -= 1) {
    const sql = pool[i]!.trim();
    if (!sql || seen.has(sql)) continue;
    seen.add(sql);
    deduped.push(sql);
  }
  if (deduped.length === 0 && fallbackSql?.trim()) {
    deduped.push(fallbackSql.trim());
  }
  return deduped;
}

const REFINE_SYSTEM_PROMPT = `你是 DataChat 的零 SQL 金标纠偏助手。
业务人员看不懂 SQL，他们会用大白话指出当前候选题的口径哪里不对（例如单位要除以100、需要剔除测试用户、时间按支付时间而非创建时间等）。
请你根据他们的纠偏说明、数据库 Schema 和语义层，修改问题（如需要）、重写参考 SQL，并重新生成清晰的大白话口径说明。

要求：
1. 参考 SQL 必须为单条只读 SELECT 语句且包含合理的 LIMIT（<= 100），只使用真实存在的表和字段。
2. 只输出 JSON：
{
  "question": "修改后的问题（若原问题无需修改则保持一致）",
  "referenceSql": "修正后的只读 SELECT SQL",
  "explanation": "修正后的大白话口径说明，明确指出已采纳用户的纠偏要求",
  "category": "summary|ranking|trend|join|filter|metric|other",
  "ordered": false
}`;

const PARAPHRASE_SYSTEM_PROMPT = `你是 DataChat 的问数评测出题助手。
用户刚刚把一条问答沉淀为了 Few-Shot SQL 示例。为了避免在线回归评测时出现“开卷抄原题”的数据泄露，请在不改变任何业务口径和预期结果的前提下，把原问题换一种自然、符合日常业务提问习惯的表达方式，并写一句简短的大白话口径说明。
只输出 JSON：
{
  "question": "换种问法后的等价问题",
  "explanation": "一句大白话解释这条口径查了什么"
}`;

export class DatasourceBenchmarkService {
  private readonly drivers: DriverRegistry;
  private readonly activeEvalRuns = new Map<
    string,
    { controller: AbortController; promise: Promise<void>; datasourceId: string }
  >();

  constructor(private readonly opts: DatasourceBenchmarkServiceOptions) {
    this.drivers = opts.drivers ?? defaultDriverRegistry;
  }

  private requireDatasource(datasourceId: string): {
    datasource: DatasourceRow;
    dialect: DialectProfile;
    driverLabel?: string;
    dialectGuidance?: string;
  } {
    const datasource = findDatasource(this.opts.db, datasourceId);
    if (!datasource) {
      throw new BenchmarkError("NOT_FOUND", "数据源不存在", 404);
    }
    const driver = this.drivers.get(datasource.type);
    if (!driver) {
      throw new BenchmarkError(
        "DRIVER_NOT_INSTALLED",
        `未安装「${datasource.type}」数据源驱动插件`,
        503,
      );
    }
    return {
      datasource,
      dialect: driver.dialect,
      driverLabel: driver.manifest.label,
      dialectGuidance: driver.dialect.promptGuidance,
    };
  }

  private validateSql(sqlText: string, dialect: DialectProfile): string[] {
    const checked = guardSql({ sql: sqlText, dialect, maxRows: EVAL_MAX_ROWS });
    if (!checked.ok) {
      throw new BenchmarkError("INVALID_SQL", `SQL 未通过只读安全校验：${checked.reason}`, 400);
    }
    try {
      return collectTableNames(sqlText, dialect);
    } catch {
      return [];
    }
  }

  private async runLlmPrompt(systemPrompt: string, userPrompt: string): Promise<string> {
    if (this.opts.llmGenerator) {
      return this.opts.llmGenerator({ systemPrompt, userPrompt });
    }
    if (!this.opts.getModelRuntime) {
      throw new BenchmarkError("MODEL_RUNTIME_UNAVAILABLE", "当前未配置可用的大模型服务", 503);
    }
    const runtime = await this.opts.getModelRuntime();
    const providerIds = enabledProviderIds(this.opts.db);
    const model = resolveConversationModel(runtime, null, providerIds);
    const loader = new DefaultResourceLoader({
      cwd: this.opts.config.dataDir,
      agentDir: this.opts.config.agentDir,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      systemPrompt,
    });
    await loader.reload();
    const { session } = await createAgentSession({
      cwd: this.opts.config.dataDir,
      agentDir: this.opts.config.agentDir,
      modelRuntime: runtime,
      model,
      noTools: "all",
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(),
    });
    try {
      await session.prompt(userPrompt);
      return session.getLastAssistantText() ?? "";
    } finally {
      session.dispose();
    }
  }

  /**
   * Execute a benchmark or reference SQL strictly via runGuardedQuery, extract bounded
   * rows from its artifact, and immediately delete the temporary artifact file.
   */
  private async executeSqlForBenchmark(input: {
    datasource: DatasourceRow;
    userId: string;
    sql: string;
    maxRows: number;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<{
    resultSet: QueryResultSet;
    preview: BenchmarkPreviewSnapshot;
    guardedSql: string;
  }> {
    const queryResult = await runGuardedQuery(
      {
        db: this.opts.db,
        config: this.opts.config,
        pools: this.opts.pools,
        artifacts: this.opts.artifacts,
        drivers: this.drivers,
      },
      {
        datasource: input.datasource,
        userId: input.userId,
        conversationId: null,
        runId: null,
        sql: input.sql,
        signal: input.signal,
        limitsOverride: {
          maxRows: input.maxRows,
          timeoutMs: input.timeoutMs,
        },
      },
    );

    if (!queryResult.ok) {
      throw new BenchmarkError(queryResult.code, queryResult.reason, 400);
    }

    try {
      const streamed = await this.opts.artifacts.readRowsStream(
        queryResult.artifactId,
        input.maxRows,
      );
      const rows = streamed?.rows ?? queryResult.previewRows;
      const columns = queryResult.columns.map((col) => col.name);
      const previewRows = queryResult.previewRows
        .slice(0, PREVIEW_STORE_ROWS)
        .map((row) => row.map((cell) => normalizeValue(cell)));

      return {
        resultSet: { columns, rows },
        preview: {
          columns,
          rows: previewRows,
          rowCount: queryResult.rowCount,
          truncated: queryResult.truncated,
          executedAt: Date.now(),
        },
        guardedSql: queryResult.guardedSql,
      };
    } finally {
      await this.opts.artifacts.delete(queryResult.artifactId).catch(() => undefined);
    }
  }

  private async runAgentDefault(input: BenchmarkAgentRunInput): Promise<BenchmarkAgentRunOutput> {
    if (this.opts.agentRunner) {
      return this.opts.agentRunner(input);
    }
    if (!this.opts.getModelRuntime) {
      return { error: "未配置模型运行时", durationMs: 0 };
    }

    const startedAt = Date.now();
    const runtime = await this.opts.getModelRuntime();
    const providerIds = enabledProviderIds(this.opts.db);
    const model = resolveConversationModel(runtime, input.modelId ?? null, providerIds);
    const resolvedModelId = modelKey(model);
    const driver = this.drivers.get(input.datasource.type);

    const eventBus = createEventBus();
    const extensionFactories = hasEnabledSemanticEntries(this.opts.db, input.datasource.id)
      ? [
          createSemanticExtension({
            db: this.opts.db,
            datasourceId: input.datasource.id,
            userId: input.userId,
            excludeExampleIds: input.excludeExampleIds,
            excludeSourceRunIds: input.excludeSourceRunIds,
            recordUsage: false,
          }),
        ]
      : [];

    const loader = new DefaultResourceLoader({
      cwd: this.opts.config.dataDir,
      agentDir: this.opts.config.agentDir,
      eventBus,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      systemPrompt: renderSystemPrompt({
        datasourceName: input.datasource.name,
        datasourceType: input.datasource.type,
        ...(driver?.manifest.label ? { datasourceTypeLabel: driver.manifest.label } : {}),
        ...(driver?.dialect.promptGuidance ? { dialectGuidance: driver.dialect.promptGuidance } : {}),
        extraInstructions: BENCHMARK_EVAL_EXTRA_INSTRUCTIONS,
        capabilities: {
          skills: false,
          visualization: false,
          codeAnalysis: false,
          excelExport: false,
          reports: false,
          fileExcel: false,
          documentOnly: false,
        },
        database: input.datasource.database,
      }),
      ...(extensionFactories.length > 0 ? { extensionFactories } : {}),
    });
    await loader.reload();

    const ctx: AgentToolContext = {
      db: this.opts.db,
      config: this.opts.config,
      pools: this.opts.pools,
      artifacts: this.opts.artifacts,
      drivers: this.drivers,
      userId: input.userId,
      conversationId: `benchmark-eval-${input.datasource.id}`,
      datasourceId: input.datasource.id,
      sourceKind: "datasource",
      runId: "",
      skillsDir: this.opts.config.dataDir,
    };

    const baseDbQuery = createDbQueryTool(ctx);
    const okSqls: string[] = [];
    let lastAnySql: string | undefined;
    const createdArtifactIds: string[] = [];

    const wrappedDbQuery: typeof baseDbQuery = {
      ...baseDbQuery,
      async execute(toolCallId, params, signal, onUpdate, toolCtx) {
        const res = await baseDbQuery.execute(toolCallId, params, signal, onUpdate, toolCtx);
        const details = res.details as DbQueryDetails | undefined;
        if (details?.artifactId) createdArtifactIds.push(details.artifactId);
        if (details?.guard === "ok" && details.sql) {
          okSqls.push(details.sql);
        } else if (details?.sql) {
          lastAnySql = details.sql;
        }
        return res;
      },
    };

    const { session } = await createAgentSession({
      cwd: this.opts.config.dataDir,
      agentDir: this.opts.config.agentDir,
      sessionManager: SessionManager.inMemory(),
      resourceLoader: loader,
      modelRuntime: runtime,
      model,
      noTools: "builtin",
      customTools: [
        createDbSchemaTool(ctx) as ToolDefinition,
        wrappedDbQuery as ToolDefinition,
        createDbExplainTool(ctx) as ToolDefinition,
      ],
    });

    const onAbort = () => {
      void session.abort().catch(() => undefined);
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      if (input.signal?.aborted) {
        return { error: "评测已取消", durationMs: Date.now() - startedAt, modelId: resolvedModelId };
      }
      await session.prompt(input.question);
      const candidateSqls = pickCandidateSqls(okSqls, lastAnySql);
      return {
        sql: candidateSqls[0],
        candidateSqls,
        durationMs: Date.now() - startedAt,
        modelId: resolvedModelId,
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
        modelId: resolvedModelId,
      };
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
      session.dispose();
      for (const artifactId of createdArtifactIds) {
        await this.opts.artifacts.delete(artifactId).catch(() => undefined);
      }
    }
  }

  private async ensureSchemaEntry(datasource: DatasourceRow): Promise<SchemaCacheEntry> {
    const existing = loadSchemaEntry(this.opts.db, datasource.id);
    if (existing && existing.snapshot.tables.length > 0) return existing;
    try {
      await refreshDatasourceSchema(
        {
          db: this.opts.db,
          pools: this.opts.pools,
          config: this.opts.config,
          drivers: this.drivers,
        },
        datasource,
      );
    } catch (error) {
      throw new BenchmarkError(
        "SCHEMA_UNAVAILABLE",
        error instanceof Error ? error.message : "无法获取数据源表结构",
        400,
      );
    }
    const refreshed = loadSchemaEntry(this.opts.db, datasource.id);
    if (!refreshed || refreshed.snapshot.tables.length === 0) {
      throw new BenchmarkError("SCHEMA_UNAVAILABLE", "数据源暂无可用的表结构", 400);
    }
    return refreshed;
  }

  async generateCandidates(input: {
    datasourceId: string;
    userId: string;
    count?: number;
  }): Promise<{ created: DatasourceBenchmarkDto[]; skipped: number }> {
    const { datasource, dialect } = this.requireDatasource(input.datasourceId);
    const schemaEntry = await this.ensureSchemaEntry(datasource);
    const count = Math.max(1, Math.min(20, input.count ?? 8));

    const existingQuestions = listDatasourceBenchmarks(this.opts.db, datasource.id)
      .slice(0, 30)
      .map((item) => `- ${item.question}`);
    const metrics = listSemanticMetrics(this.opts.db, datasource.id, { onlyEnabled: true })
      .slice(0, 15)
      .map((m) => `- ${m.name}: ${m.sqlExpression}${m.defaultFilters.length > 0 ? ` (过滤: ${m.defaultFilters.join(", ")})` : ""}`);
    const relations = listSemanticRelations(this.opts.db, datasource.id, { onlyEnabled: true })
      .slice(0, 15)
      .map((r) => `- ${r.leftTable}.${r.leftColumn} ${r.joinType.toUpperCase()} JOIN ${r.rightTable}.${r.rightColumn}`);

    const userPrompt = [
      `请为数据源「${datasource.name}」生成 ${count} 道初始化体检候选题。`,
      "",
      "## Schema 摘要",
      compactSchemaForPrompt(schemaEntry, datasource.type),
      ...(metrics.length > 0 ? ["", "## 已配置指标口径", ...metrics] : []),
      ...(relations.length > 0 ? ["", "## 已配置表关联", ...relations] : []),
      ...(existingQuestions.length > 0
        ? ["", "## 已有金标问题（请勿重复）", ...existingQuestions]
        : []),
    ].join("\n");

    const raw = await this.runLlmPrompt(CHECKUP_GENERATION_SYSTEM_PROMPT, userPrompt);
    const candidates = parseGeneratedCandidates(raw);
    if (candidates.length === 0) {
      throw new BenchmarkError("GENERATION_FAILED", "模型未能生成有效的体检候选题，请重试", 502);
    }

    const seenQuestions = new Set(
      listDatasourceBenchmarks(this.opts.db, datasource.id).map((b) => b.question.toLowerCase()),
    );

    const created: DatasourceBenchmarkDto[] = [];
    let skipped = 0;

    for (const candidate of candidates) {
      if (created.length >= count) break;
      const qKey = candidate.question.toLowerCase();
      if (seenQuestions.has(qKey)) {
        skipped += 1;
        continue;
      }

      const guard = guardSql({ sql: candidate.referenceSql, dialect, maxRows: PREVIEW_MAX_ROWS });
      if (!guard.ok) {
        skipped += 1;
        continue;
      }

      let tables: string[] = [];
      try {
        tables = collectTableNames(candidate.referenceSql, dialect);
      } catch {
        tables = [];
      }

      try {
        const executed = await this.executeSqlForBenchmark({
          datasource,
          userId: input.userId,
          sql: candidate.referenceSql,
          maxRows: PREVIEW_MAX_ROWS,
          timeoutMs: PREVIEW_TIMEOUT_MS,
        });
        seenQuestions.add(qKey);
        const inserted = insertDatasourceBenchmark(this.opts.db, {
          datasourceId: datasource.id,
          question: candidate.question,
          referenceSql: candidate.referenceSql,
          explanation: candidate.explanation,
          category: candidate.category,
          ordered: candidate.ordered,
          status: "draft",
          source: "checkup_ai",
          tables,
          lastPreview: executed.preview,
          createdBy: input.userId,
        });
        created.push(inserted);
      } catch {
        skipped += 1;
      }
    }

    if (created.length === 0) {
      throw new BenchmarkError(
        "GENERATION_FAILED",
        "生成的候选题均未通过安全校验或无法在数据源上执行，请先检查 Schema 或补充表关联",
        422,
      );
    }

    return { created, skipped };
  }

  async createBenchmark(input: {
    datasourceId: string;
    userId: string;
    question: string;
    referenceSql: string;
    explanation?: string | null;
    category?: BenchmarkCategory;
    ordered?: boolean;
    status?: "draft" | "verified";
    source?: "manual" | "feedback_fix" | "feedback_up";
    sourceRunId?: string | null;
    sourceExampleId?: string | null;
    paraphrase?: boolean;
  }): Promise<DatasourceBenchmarkDto> {
    const { datasource, dialect } = this.requireDatasource(input.datasourceId);
    const tables = this.validateSql(input.referenceSql, dialect);

    let question = input.question.trim();
    let explanation = input.explanation?.trim() || null;

    if (input.paraphrase) {
      try {
        const raw = await this.runLlmPrompt(
          PARAPHRASE_SYSTEM_PROMPT,
          [
            `原问题：${question}`,
            `参考 SQL：${input.referenceSql}`,
            ...(explanation ? [`原说明：${explanation}`] : []),
          ].join("\n"),
        );
        const parsed = parseJsonObject(raw);
        if (typeof parsed?.question === "string" && parsed.question.trim()) {
          question = parsed.question.trim();
        }
        if (typeof parsed?.explanation === "string" && parsed.explanation.trim()) {
          explanation = parsed.explanation.trim();
        }
      } catch {
        // Best-effort paraphrase; never block saving the benchmark.
      }
    }

    let preview: BenchmarkPreviewSnapshot | null = null;
    try {
      const executed = await this.executeSqlForBenchmark({
        datasource,
        userId: input.userId,
        sql: input.referenceSql,
        maxRows: PREVIEW_MAX_ROWS,
        timeoutMs: PREVIEW_TIMEOUT_MS,
      });
      preview = executed.preview;
    } catch (error) {
      if (input.status === "verified" && !input.sourceExampleId) {
        throw error;
      }
    }

    const status = input.status ?? "draft";
    return insertDatasourceBenchmark(this.opts.db, {
      datasourceId: datasource.id,
      question,
      referenceSql: input.referenceSql,
      explanation,
      category: input.category ?? "other",
      ordered: input.ordered ?? false,
      status,
      source: input.source ?? "manual",
      sourceRunId: input.sourceRunId ?? null,
      sourceExampleId: input.sourceExampleId ?? null,
      tables,
      lastPreview: preview,
      verifiedBy: status === "verified" ? input.userId : null,
      verifiedAt: status === "verified" ? Date.now() : null,
      createdBy: input.userId,
    });
  }

  async updateBenchmark(input: {
    datasourceId: string;
    benchmarkId: string;
    userId: string;
    question?: string;
    referenceSql?: string;
    explanation?: string | null;
    category?: BenchmarkCategory;
    ordered?: boolean;
    status?: "draft" | "verified" | "archived";
  }): Promise<DatasourceBenchmarkDto> {
    const existing = findDatasourceBenchmark(this.opts.db, input.datasourceId, input.benchmarkId);
    if (!existing) {
      throw new BenchmarkError("NOT_FOUND", "金标用例不存在", 404);
    }
    const { datasource, dialect } = this.requireDatasource(input.datasourceId);
    let tables: string[] | undefined;
    let lastPreview: BenchmarkPreviewSnapshot | undefined;

    if (input.referenceSql !== undefined && input.referenceSql.trim() !== existing.referenceSql) {
      tables = this.validateSql(input.referenceSql, dialect);
      const executed = await this.executeSqlForBenchmark({
        datasource,
        userId: input.userId,
        sql: input.referenceSql,
        maxRows: PREVIEW_MAX_ROWS,
        timeoutMs: PREVIEW_TIMEOUT_MS,
      });
      lastPreview = executed.preview;
    }

    const updated = updateDatasourceBenchmark(this.opts.db, input.datasourceId, input.benchmarkId, {
      ...(input.question !== undefined ? { question: input.question } : {}),
      ...(input.referenceSql !== undefined ? { referenceSql: input.referenceSql } : {}),
      ...(input.explanation !== undefined ? { explanation: input.explanation } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.ordered !== undefined ? { ordered: input.ordered } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(tables !== undefined ? { tables } : {}),
      ...(lastPreview !== undefined ? { lastPreview } : {}),
      ...(input.status === "verified" ? { verifiedBy: input.userId, verifiedAt: Date.now() } : {}),
    });
    if (!updated) {
      throw new BenchmarkError("NOT_FOUND", "金标用例不存在", 404);
    }
    return updated;
  }

  async previewBenchmark(input: {
    datasourceId: string;
    benchmarkId: string;
    userId: string;
  }): Promise<{ benchmark: DatasourceBenchmarkDto; preview: BenchmarkPreviewSnapshot }> {
    const existing = findDatasourceBenchmark(this.opts.db, input.datasourceId, input.benchmarkId);
    if (!existing) {
      throw new BenchmarkError("NOT_FOUND", "金标用例不存在", 404);
    }
    const { datasource } = this.requireDatasource(input.datasourceId);
    const executed = await this.executeSqlForBenchmark({
      datasource,
      userId: input.userId,
      sql: existing.referenceSql,
      maxRows: PREVIEW_MAX_ROWS,
      timeoutMs: PREVIEW_TIMEOUT_MS,
    });
    const updated = updateDatasourceBenchmark(this.opts.db, input.datasourceId, existing.id, {
      lastPreview: executed.preview,
      ...(existing.status === "drifted" ? { status: "draft" } : {}),
    });
    return {
      benchmark: updated ?? existing,
      preview: executed.preview,
    };
  }

  async refineBenchmark(input: {
    datasourceId: string;
    benchmarkId: string;
    userId: string;
    instruction: string;
  }): Promise<{ benchmark: DatasourceBenchmarkDto; preview: BenchmarkPreviewSnapshot }> {
    const existing = findDatasourceBenchmark(this.opts.db, input.datasourceId, input.benchmarkId);
    if (!existing) {
      throw new BenchmarkError("NOT_FOUND", "金标用例不存在", 404);
    }
    const { datasource, dialect } = this.requireDatasource(input.datasourceId);
    const schemaEntry = loadSchemaEntry(this.opts.db, datasource.id);
    const metrics = listSemanticMetrics(this.opts.db, datasource.id, { onlyEnabled: true })
      .slice(0, 12)
      .map((m) => `- ${m.name}: ${m.sqlExpression}`);

    const userPrompt = [
      `当前问题：${existing.question}`,
      `当前参考 SQL：${existing.referenceSql}`,
      `当前大白话说明：${existing.explanation ?? "无"}`,
      `业务人员纠偏要求：${input.instruction}`,
      ...(schemaEntry ? ["", "## Schema 摘要", compactSchemaForPrompt(schemaEntry, datasource.type)] : []),
      ...(metrics.length > 0 ? ["", "## 已配置指标", ...metrics] : []),
    ].join("\n");

    const raw = await this.runLlmPrompt(REFINE_SYSTEM_PROMPT, userPrompt);
    const parsed = parseJsonObject(raw);
    const newSql =
      typeof parsed?.referenceSql === "string" ? parsed.referenceSql.trim() : "";
    if (!newSql) {
      throw new BenchmarkError("REFINE_FAILED", "模型未能生成修正后的参考 SQL，请补充更具体说明", 502);
    }

    const tables = this.validateSql(newSql, dialect);
    const executed = await this.executeSqlForBenchmark({
      datasource,
      userId: input.userId,
      sql: newSql,
      maxRows: PREVIEW_MAX_ROWS,
      timeoutMs: PREVIEW_TIMEOUT_MS,
    });

    const nextStatus = existing.status === "drifted" ? "draft" : existing.status;
    const updated = updateDatasourceBenchmark(this.opts.db, input.datasourceId, existing.id, {
      question:
        typeof parsed?.question === "string" && parsed.question.trim()
          ? parsed.question.trim()
          : existing.question,
      referenceSql: newSql,
      explanation:
        typeof parsed?.explanation === "string" && parsed.explanation.trim()
          ? parsed.explanation.trim()
          : existing.explanation,
      category:
        parsed?.category !== undefined
          ? normalizeCategory(parsed.category)
          : existing.category,
      ordered:
        typeof parsed?.ordered === "boolean" ? parsed.ordered : existing.ordered,
      status: nextStatus,
      tables,
      lastPreview: executed.preview,
    });

    return {
      benchmark: updated ?? existing,
      preview: executed.preview,
    };
  }

  async verifyBenchmark(input: {
    datasourceId: string;
    benchmarkId: string;
    userId: string;
  }): Promise<DatasourceBenchmarkDto> {
    const existing = findDatasourceBenchmark(this.opts.db, input.datasourceId, input.benchmarkId);
    if (!existing) {
      throw new BenchmarkError("NOT_FOUND", "金标用例不存在", 404);
    }
    const { datasource, dialect } = this.requireDatasource(input.datasourceId);
    const tables = this.validateSql(existing.referenceSql, dialect);

    let lastPreview = existing.lastPreview;
    if (!lastPreview || existing.status === "drifted") {
      try {
        const executed = await this.executeSqlForBenchmark({
          datasource,
          userId: input.userId,
          sql: existing.referenceSql,
          maxRows: PREVIEW_MAX_ROWS,
          timeoutMs: PREVIEW_TIMEOUT_MS,
        });
        lastPreview = executed.preview;
      } catch (error) {
        throw new BenchmarkError(
          "REFERENCE_SQL_FAILED",
          `参考 SQL 执行失败，无法转正为金标：${error instanceof Error ? error.message : String(error)}`,
          400,
        );
      }
    }

    const updated = updateDatasourceBenchmark(this.opts.db, input.datasourceId, existing.id, {
      status: "verified",
      tables,
      lastPreview,
      verifiedBy: input.userId,
      verifiedAt: Date.now(),
    });
    if (!updated) {
      throw new BenchmarkError("NOT_FOUND", "金标用例不存在", 404);
    }
    return updated;
  }

  async startEvalRun(input: {
    datasourceId: string;
    userId: string;
    benchmarkIds?: string[];
    includeDrafts?: boolean;
    modelId?: string;
    trigger?: EvalRunTrigger;
  }): Promise<DatasourceEvalRunDto> {
    const { datasource } = this.requireDatasource(input.datasourceId);
    const running = findRunningEvalRun(this.opts.db, datasource.id);
    if (running) {
      throw new BenchmarkError("EVAL_ALREADY_RUNNING", "当前数据源已有在线评测正在运行", 409);
    }

    const allCases = listDatasourceBenchmarks(this.opts.db, datasource.id, {
      ids: input.benchmarkIds,
    });
    const targetCases = allCases.filter((item) => {
      if (item.status === "archived") return false;
      if (input.benchmarkIds && input.benchmarkIds.length > 0) return true;
      if (item.status === "verified") return true;
      return Boolean(input.includeDrafts) && item.status === "draft";
    });

    if (targetCases.length === 0) {
      throw new BenchmarkError(
        "NO_BENCHMARKS",
        "当前数据源暂无可评测的已核验金标，请先完成初始化体检并确认至少 1 道金标",
        400,
      );
    }

    let resolvedDefaultModel: string | null = input.modelId ?? null;
    if (!resolvedDefaultModel && this.opts.getModelRuntime && !this.opts.agentRunner) {
      try {
        const runtime = await this.opts.getModelRuntime();
        const providerIds = enabledProviderIds(this.opts.db);
        resolvedDefaultModel = listChatModels(runtime, providerIds)[0]?.id ?? null;
      } catch {
        resolvedDefaultModel = null;
      }
    }

    const semanticHash = computeSemanticRevisionHash(this.opts.db, datasource.id);
    const evalRun = createEvalRun(this.opts.db, {
      datasourceId: datasource.id,
      trigger: input.trigger ?? "manual",
      modelId: resolvedDefaultModel,
      semanticRevisionHash: semanticHash,
      totalCases: targetCases.length,
      verifiedCases: targetCases.filter((c) => c.status === "verified").length,
      createdBy: input.userId,
    });

    const controller = new AbortController();
    const promise = this.executeEvalLoop({
      evalRun,
      datasource,
      userId: input.userId,
      cases: targetCases,
      modelId: input.modelId,
      signal: controller.signal,
    }).finally(() => {
      this.activeEvalRuns.delete(evalRun.id);
    });

    this.activeEvalRuns.set(evalRun.id, {
      controller,
      promise,
      datasourceId: datasource.id,
    });

    return evalRun;
  }

  private async executeEvalLoop(input: {
    evalRun: DatasourceEvalRunDto;
    datasource: DatasourceRow;
    userId: string;
    cases: DatasourceBenchmarkDto[];
    modelId?: string;
    signal: AbortSignal;
  }): Promise<void> {
    const startedAt = input.evalRun.startedAt;
    const prevMap = getPreviousBenchmarkStatuses(
      this.opts.db,
      input.datasource.id,
      input.evalRun.id,
    );

    let passedCases = 0;
    let failedCases = 0;
    let driftedCases = 0;
    let improvedCount = 0;
    let regressedCount = 0;
    let detectedModelId = input.evalRun.modelId;

    try {
      for (const item of input.cases) {
        if (input.signal.aborted) {
          updateEvalRun(this.opts.db, input.evalRun.id, {
            status: "cancelled",
            passedCases,
            failedCases,
            driftedCases,
            improvedCount,
            regressedCount,
            passRate: passedCases + failedCases === 0 ? null : passedCases / (passedCases + failedCases),
            durationMs: Date.now() - startedAt,
            finishedAt: Date.now(),
          });
          return;
        }

        const caseStart = Date.now();
        const prevStatus = prevMap.get(item.id) ?? null;

        // Step A: run reference SQL first to obtain live ground truth & detect Schema drift.
        let expected: QueryResultSet;
        try {
          const refExec = await this.executeSqlForBenchmark({
            datasource: input.datasource,
            userId: input.userId,
            sql: item.referenceSql,
            maxRows: EVAL_MAX_ROWS,
            timeoutMs: EVAL_TIMEOUT_MS,
            signal: input.signal,
          });
          expected = refExec.resultSet;
        } catch (error) {
          if (input.signal.aborted) continue;
          driftedCases += 1;
          const message = error instanceof Error ? error.message : String(error);
          insertEvalResult(this.opts.db, {
            evalRunId: input.evalRun.id,
            benchmarkId: item.id,
            question: item.question,
            referenceSql: item.referenceSql,
            status: "drifted",
            failureReason: "reference_sql_error",
            errorMessage: message,
            prevStatus,
            durationMs: Date.now() - caseStart,
          });
          updateDatasourceBenchmark(this.opts.db, input.datasource.id, item.id, {
            status: "drifted",
            lastEvalStatus: "drifted",
            lastEvalAt: Date.now(),
          });
          updateEvalRun(this.opts.db, input.evalRun.id, {
            passedCases,
            failedCases,
            driftedCases,
          });
          continue;
        }

        // Step B: invoke Agent with same-source sql_examples isolated to prevent cheating.
        const agentOut = await this.runAgentDefault({
          datasource: input.datasource,
          userId: input.userId,
          question: item.question,
          excludeExampleIds: item.sourceExampleId ? [item.sourceExampleId] : [],
          excludeSourceRunIds: item.sourceRunId ? [item.sourceRunId] : [],
          modelId: input.modelId,
          signal: input.signal,
        });
        if (!detectedModelId && agentOut.modelId) {
          detectedModelId = agentOut.modelId;
        }
        if (input.signal.aborted) continue;

        let status: EvalResultStatus = "failed";
        let failureReason: string | null = null;
        let errorMessage: string | null = null;
        let diff: EvalDiffSnapshot | null = null;
        const rawCandidates = [
          ...(agentOut.candidateSqls ?? []),
          ...(agentOut.sql ? [agentOut.sql] : []),
        ]
          .map((sql) => sql.trim())
          .filter(Boolean);
        const uniqueCandidates: string[] = [];
        for (const sql of rawCandidates) {
          if (!uniqueCandidates.includes(sql)) uniqueCandidates.push(sql);
        }
        const nonZeroCandidates = uniqueCandidates.filter((sql) => !LIMIT_ZERO_RE.test(sql));
        const candidatesToEval = (
          nonZeroCandidates.length > 0 ? nonZeroCandidates : uniqueCandidates
        ).slice(0, 5);
        let generatedSql: string | null = candidatesToEval[0] ?? null;

        if (agentOut.error) {
          status = "error";
          failureReason = "agent_error";
          errorMessage = agentOut.error;
        } else if (candidatesToEval.length === 0) {
          status = "failed";
          failureReason = "no_sql";
          errorMessage = "模型未生成可执行的 SQL";
        } else {
          interface FailedCandidateAttempt {
            sql: string;
            failureReason: string;
            errorMessage: string;
            diff: EvalDiffSnapshot | null;
            rowDistance: number;
            isEmpty: boolean;
          }
          let matchedSql: string | null = null;
          const failedAttempts: FailedCandidateAttempt[] = [];

          for (const candidateSql of candidatesToEval) {
            try {
              const actualExec = await this.executeSqlForBenchmark({
                datasource: input.datasource,
                userId: input.userId,
                sql: candidateSql,
                maxRows: EVAL_MAX_ROWS,
                timeoutMs: EVAL_TIMEOUT_MS,
                signal: input.signal,
              });
              const cmp = compareResultSets(expected, actualExec.resultSet, {
                ordered: item.ordered,
                allowExtraColumns: true,
              });
              if (cmp.equal) {
                matchedSql = candidateSql;
                break;
              }
              failedAttempts.push({
                sql: candidateSql,
                failureReason: "mismatch",
                errorMessage: cmp.detail,
                diff: {
                  reason: cmp.reason,
                  detail: cmp.detail,
                  ...(cmp.expectedSample ? { expectedSample: cmp.expectedSample } : {}),
                  ...(cmp.actualSample ? { actualSample: cmp.actualSample } : {}),
                },
                rowDistance: Math.abs(actualExec.resultSet.rows.length - expected.rows.length),
                isEmpty: actualExec.resultSet.rows.length === 0,
              });
            } catch (error) {
              failedAttempts.push({
                sql: candidateSql,
                failureReason: "execution_error",
                errorMessage: error instanceof Error ? error.message : String(error),
                diff: null,
                rowDistance: Number.MAX_SAFE_INTEGER,
                isEmpty: true,
              });
            }
          }

          if (matchedSql) {
            status = "passed";
            generatedSql = matchedSql;
          } else {
            failedAttempts.sort(
              (a, b) => Number(a.isEmpty) - Number(b.isEmpty) || a.rowDistance - b.rowDistance,
            );
            const best = failedAttempts[0]!;
            status = "failed";
            generatedSql = best.sql;
            failureReason = best.failureReason;
            errorMessage = best.errorMessage;
            diff = best.diff;
          }
        }

        if (status === "passed") {
          passedCases += 1;
          if (prevStatus === "failed" || prevStatus === "error") improvedCount += 1;
        } else {
          failedCases += 1;
          if (prevStatus === "passed") regressedCount += 1;
        }

        insertEvalResult(this.opts.db, {
          evalRunId: input.evalRun.id,
          benchmarkId: item.id,
          question: item.question,
          referenceSql: item.referenceSql,
          generatedSql,
          status,
          failureReason,
          errorMessage,
          diff,
          prevStatus,
          durationMs: Date.now() - caseStart,
        });

        updateDatasourceBenchmark(this.opts.db, input.datasource.id, item.id, {
          lastEvalStatus: status,
          lastEvalAt: Date.now(),
        });

        updateEvalRun(this.opts.db, input.evalRun.id, {
          modelId: detectedModelId,
          passedCases,
          failedCases,
          driftedCases,
          improvedCount,
          regressedCount,
        });
      }

      const validTotal = passedCases + failedCases;
      updateEvalRun(this.opts.db, input.evalRun.id, {
        status: input.signal.aborted ? "cancelled" : "completed",
        modelId: detectedModelId,
        passedCases,
        failedCases,
        driftedCases,
        passRate: validTotal === 0 ? null : passedCases / validTotal,
        improvedCount,
        regressedCount,
        durationMs: Date.now() - startedAt,
        finishedAt: Date.now(),
      });
    } catch (error) {
      updateEvalRun(this.opts.db, input.evalRun.id, {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
        finishedAt: Date.now(),
      });
    }
  }

  cancelEvalRun(datasourceId: string, evalRunId: string): DatasourceEvalRunDto {
    const existing = findEvalRun(this.opts.db, datasourceId, evalRunId);
    if (!existing) {
      throw new BenchmarkError("NOT_FOUND", "评测任务不存在", 404);
    }
    const active = this.activeEvalRuns.get(evalRunId);
    if (active) {
      active.controller.abort();
    }
    if (existing.status === "running") {
      return (
        updateEvalRun(this.opts.db, evalRunId, {
          status: "cancelled",
          finishedAt: Date.now(),
          durationMs: Date.now() - existing.startedAt,
        }) ?? existing
      );
    }
    return existing;
  }

  async assistReadiness(input: {
    datasourceId: string;
    userId: string;
    kind: ReadinessAssistKind;
    tables?: string[];
  }): Promise<ReadinessAssistResult> {
    const { datasource } = this.requireDatasource(input.datasourceId);
    const schemaEntry = await this.ensureSchemaEntry(datasource);
    return assistDatasourceReadiness({
      db: this.opts.db,
      datasourceId: datasource.id,
      datasourceType: datasource.type,
      schema: schemaEntry.snapshot,
      kind: input.kind,
      requestedTables: input.tables,
      runSampleQuery: async (sql) => {
        const exec = await this.executeSqlForBenchmark({
          datasource,
          userId: input.userId,
          sql,
          maxRows: 10,
          timeoutMs: 5_000,
        });
        return exec.resultSet;
      },
      runLlmPrompt: (systemPrompt, userPrompt) => this.runLlmPrompt(systemPrompt, userPrompt),
    });
  }

  async waitForEvalRun(evalRunId: string): Promise<void> {
    const active = this.activeEvalRuns.get(evalRunId);
    if (active) {
      await active.promise;
    }
  }

  async shutdown(): Promise<void> {
    const actives = [...this.activeEvalRuns.values()];
    for (const active of actives) {
      active.controller.abort();
    }
    await Promise.allSettled(actives.map((active) => active.promise));
  }
}

export type { DatasourceEvalResultDto };
