import { and, eq, gte, isNotNull, lt, ne } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  conversations,
  queryAudit,
  runFeedback,
  runs,
} from "../db/schema.js";
import {
  SCHEMA_CACHE_TTL_MS,
  loadSchemaEntry,
} from "../db/repositories/schema-cache.js";
import {
  listSemanticMetrics,
  listSemanticRelations,
} from "../db/repositories/semantic-layer.js";
import {
  getDatasourceFeedbackSummary,
  listSqlExamples,
} from "../db/repositories/sql-examples.js";
import {
  findLatestCompletedEvalRuns,
  findRunningEvalRun,
  getBenchmarkCounts,
  listDatasourceBenchmarks,
  listEvalRuns,
  type BenchmarkCounts,
  type DatasourceEvalRunDto,
} from "../db/repositories/datasource-benchmarks.js";
import { normalizeTableName } from "../agent/sql/scope.js";
import { computeSemanticRevisionHash } from "./semantic-layer.js";

const DAY_MS = 86_400_000;
const CODED_COLUMN_RE =
  /(^|_)(status|state|type|kind|flag|code|level|mode|channel|source)$/i;
const DATETIME_TYPE_RE = /(date|time|timestamp)/i;
const SOFT_DELETE_COL_RE = /^(is_deleted|deleted_at|del_flag|deleted)$/i;

export type ReadinessGrade = "excellent" | "good" | "fair" | "poor";
export type ReadinessSeverity = "high" | "medium" | "low";
export type ReadinessSuggestedAction =
  | "refresh_schema"
  | "ai_comments"
  | "ai_enum_audit"
  | "ai_metrics"
  | "ai_relations"
  | "generate_benchmarks"
  | "verify_benchmarks";

export interface ReadinessPriorityTable {
  name: string;
  comment: string | null;
  rowEstimate: number | null;
  totalColumns: number;
  missingComments: number;
  codedWithoutComment: number;
}

export interface ReadinessDimension {
  key: "readability" | "relations" | "ambiguity" | "coverage";
  label: string;
  score: number;
  weight: number;
  summary: string;
}

export interface ReadinessIssue {
  severity: ReadinessSeverity;
  category: "schema" | "readability" | "relations" | "ambiguity" | "coverage";
  title: string;
  detail: string;
  affectedTables: string[];
  suggestedAction?: ReadinessSuggestedAction;
}

export interface ReadinessReport {
  score: number;
  grade: ReadinessGrade;
  schemaAvailable: boolean;
  schemaStale: boolean;
  tableCount: number;
  columnCount: number;
  priorityTables: ReadinessPriorityTable[];
  dimensions: ReadinessDimension[];
  issues: ReadinessIssue[];
}

export interface StaleKnowledgeItem {
  id: string;
  label: string;
  reason: string;
  affectedTables: string[];
}

export interface StaleKnowledgeReport {
  metrics: StaleKnowledgeItem[];
  relations: StaleKnowledgeItem[];
  examples: StaleKnowledgeItem[];
}

export interface DatasourceHealthOverview {
  range: { days: number; from: number; to: number };
  readiness: ReadinessReport;
  benchmarks: BenchmarkCounts;
  latestEvalRun: DatasourceEvalRunDto | null;
  latestCompletedEvalRun: DatasourceEvalRunDto | null;
  previousCompletedEvalRun: DatasourceEvalRunDto | null;
  semanticStaleSinceLastEval: boolean;
  recentTrend: Array<{
    evalRunId: string;
    startedAt: number;
    passRate: number | null;
    passedCases: number;
    failedCases: number;
    driftedCases: number;
    modelId: string | null;
  }>;
  runtime: {
    runs: {
      total: number;
      ok: number;
      error: number;
      aborted: number;
      successRate: number;
    };
    queries: {
      total: number;
      ok: number;
      rejected: number;
      error: number;
      timeout: number;
      emptyResultCount: number;
      emptyResultRate: number;
      firstPassSqlRate: number;
      avgSqlPerRun: number;
    };
    feedback: {
      positive: number;
      negative: number;
      pendingNegative: number;
      pendingPositive: number;
    };
  };
  staleKnowledge: StaleKnowledgeReport;
}

function toGrade(score: number): ReadinessGrade {
  if (score >= 85) return "excellent";
  if (score >= 70) return "good";
  if (score >= 50) return "fair";
  return "poor";
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Compute an objective 0-100 AI-readiness score from cached schema, semantic layer
 * coverage, foreign-key/relation connectivity, and common ambiguity hazards.
 */
export function computeReadinessCheckup(
  db: Db,
  datasourceId: string,
  now = Date.now(),
): ReadinessReport {
  const schemaEntry = loadSchemaEntry(db, datasourceId);
  const metrics = listSemanticMetrics(db, datasourceId, { onlyEnabled: true });
  const relations = listSemanticRelations(db, datasourceId, { onlyEnabled: true });
  const examples = listSqlExamples(db, datasourceId, { onlyEnabled: true });
  const benchmarkCounts = getBenchmarkCounts(db, datasourceId);

  if (!schemaEntry || schemaEntry.snapshot.tables.length === 0) {
    return {
      score: 0,
      grade: "poor",
      schemaAvailable: false,
      schemaStale: true,
      tableCount: 0,
      columnCount: 0,
      priorityTables: [],
      dimensions: [
        { key: "readability", label: "Schema 可读性", score: 0, weight: 0.35, summary: "尚未缓存表结构" },
        { key: "relations", label: "关联清晰度", score: 0, weight: 0.25, summary: "尚未缓存表结构" },
        { key: "ambiguity", label: "口径清晰度", score: 0, weight: 0.2, summary: "尚未缓存表结构" },
        { key: "coverage", label: "知识与金标覆盖", score: 0, weight: 0.2, summary: "等待结构刷新" },
      ],
      issues: [
        {
          severity: "high",
          category: "schema",
          title: "尚未获取数据源表结构快照",
          detail: schemaEntry?.error
            ? `最近一次刷新失败：${schemaEntry.error}`
            : "请先在数据源列表或权限测试中刷新 Schema 后再执行体检。",
          affectedTables: [],
          suggestedAction: "refresh_schema",
        },
      ],
    };
  }

  const tables = schemaEntry.snapshot.tables;
  const schemaStale =
    Boolean(schemaEntry.error) || now - schemaEntry.refreshedAt > SCHEMA_CACHE_TTL_MS;
  const issues: ReadinessIssue[] = [];

  if (schemaStale) {
    issues.push({
      severity: "medium",
      category: "schema",
      title: schemaEntry.error ? "Schema 刷新失败，当前使用旧快照" : "Schema 缓存已超过 24 小时",
      detail: schemaEntry.error
        ? `最近刷新报错：${schemaEntry.error}`
        : "建议刷新一次 Schema，确保金标和语义层与线上表结构保持同步。",
      affectedTables: [],
      suggestedAction: "refresh_schema",
    });
  }

  // Build per-table stats and rank by business importance (rowEstimate desc, missing comments desc, name asc).
  const tableStats = tables.map((t) => {
    const missingComments = t.columns.filter((c) => !c.comment?.trim()).length;
    const codedWithoutComment = t.columns.filter(
      (c) => !SOFT_DELETE_COL_RE.test(c.name) && CODED_COLUMN_RE.test(c.name) && !c.comment?.trim(),
    ).length;
    return {
      table: t,
      name: t.name,
      comment: t.comment,
      rowEstimate: t.rowEstimate,
      totalColumns: t.columns.length,
      missingComments,
      codedWithoutComment,
      missingTableComment: !t.comment?.trim(),
    };
  });

  const importanceSort = (
    a: (typeof tableStats)[number],
    b: (typeof tableStats)[number],
  ): number =>
    (b.rowEstimate ?? -1) - (a.rowEstimate ?? -1) ||
    b.missingComments - a.missingComments ||
    b.codedWithoutComment - a.codedWithoutComment ||
    a.name.localeCompare(b.name);

  const sortedStats = [...tableStats].sort(importanceSort);
  const statsByName = new Map(tableStats.map((s) => [s.name, s]));
  const sortTableNames = (names: Iterable<string>): string[] =>
    [...new Set(names)].sort((a, b) => {
      const sa = statsByName.get(a);
      const sb = statsByName.get(b);
      if (sa && sb) return importanceSort(sa, sb);
      return a.localeCompare(b);
    });

  const priorityTables: ReadinessPriorityTable[] = sortedStats
    .filter((s) => s.missingTableComment || s.missingComments > 0 || s.codedWithoutComment > 0)
    .slice(0, 8)
    .map((s) => ({
      name: s.name,
      comment: s.comment,
      rowEstimate: s.rowEstimate,
      totalColumns: s.totalColumns,
      missingComments: s.missingComments,
      codedWithoutComment: s.codedWithoutComment,
    }));

  // 1. Readability (35%): table comment coverage (40%) + column comment coverage (60%).
  const tablesWithComments = tables.filter((t) => Boolean(t.comment?.trim())).length;
  const tablesNeedingComments = sortedStats
    .filter((s) => s.missingTableComment || s.missingComments > 0)
    .map((s) => s.name);
  let totalColumns = 0;
  let columnsWithComments = 0;
  for (const table of tables) {
    totalColumns += table.columns.length;
    columnsWithComments += table.columns.filter((c) => Boolean(c.comment?.trim())).length;
  }
  const tableCommentRatio = tables.length === 0 ? 0 : tablesWithComments / tables.length;
  const colCommentRatio = totalColumns === 0 ? 0 : columnsWithComments / totalColumns;
  const readabilityScore = clampScore((tableCommentRatio * 0.4 + colCommentRatio * 0.6) * 100);

  if (tablesNeedingComments.length > 0 && (tablesWithComments < tables.length || colCommentRatio < 0.6)) {
    const missingTableCount = tables.length - tablesWithComments;
    issues.push({
      severity: missingTableCount > tables.length / 2 || colCommentRatio < 0.3 ? "high" : "medium",
      category: "readability",
      title: `字段注释覆盖率 ${Math.round(colCommentRatio * 100)}%（${columnsWithComments}/${totalColumns}）`,
      detail:
        missingTableCount > 0
          ? `${missingTableCount} 张表缺少表注释；缩写或业务语义不明的字段可用 AI 结合采样数据生成注释或 ALTER TABLE 脚本。`
          : "部分字段缺少注释，容易导致模型选错列或误解单位，可用 AI 结合采样数据生成字段注释建议。",
      affectedTables: tablesNeedingComments.slice(0, 8),
      suggestedAction: "ai_comments",
    });
  }

  // 2. Relation clarity (25%): tables connected via FK or enabled semantic_relations.
  const connectedTables = new Set<string>();
  for (const table of tables) {
    const tableKey = normalizeTableName(table.name);
    if (table.foreignKeys.length > 0) {
      connectedTables.add(tableKey);
      for (const fk of table.foreignKeys) {
        connectedTables.add(normalizeTableName(fk.referencedTable));
      }
    }
  }
  for (const rel of relations) {
    connectedTables.add(normalizeTableName(rel.leftTable));
    connectedTables.add(normalizeTableName(rel.rightTable));
  }
  const orphanTables =
    tables.length <= 1
      ? []
      : sortTableNames(
          tables
            .filter((t) => !connectedTables.has(normalizeTableName(t.name)))
            .map((t) => t.name),
        );
  const relationsScore =
    tables.length <= 1
      ? 100
      : clampScore(((tables.length - orphanTables.length) / tables.length) * 100);

  if (orphanTables.length > 0) {
    issues.push({
      severity: orphanTables.length >= Math.ceil(tables.length * 0.5) ? "high" : "medium",
      category: "relations",
      title: `发现 ${orphanTables.length} 张未声明关联关系的孤岛表`,
      detail: "缺少外键且未配置「标准表关联」时，多表 JOIN 问数容易猜错关联键或造成行数翻倍。",
      affectedTables: orphanTables.slice(0, 8),
      suggestedAction: "ai_relations",
    });
  }

  // 3. Ambiguity risks (20%): undocumented enum/status columns, multi-time columns, unguarded soft deletes.
  const metricsByTable = new Map<string, typeof metrics>();
  for (const metric of metrics) {
    if (!metric.tableName) continue;
    const key = normalizeTableName(metric.tableName);
    const list = metricsByTable.get(key) ?? [];
    list.push(metric);
    metricsByTable.set(key, list);
  }

  const undocumentedCodedTables = new Set<string>();
  const undocumentedCodedSamples: string[] = [];
  const multiTimeTables: string[] = [];
  const softDeleteTables: string[] = [];

  for (const table of tables) {
    const key = normalizeTableName(table.name);
    const tableMetrics = metricsByTable.get(key) ?? [];
    const filterText = tableMetrics
      .flatMap((m) => m.defaultFilters)
      .join(" ")
      .toLowerCase();

    const timeColumns: string[] = [];
    for (const col of table.columns) {
      const colLower = col.name.toLowerCase();
      if (SOFT_DELETE_COL_RE.test(col.name)) {
        if (!filterText.includes(colLower)) {
          if (!softDeleteTables.includes(table.name)) softDeleteTables.push(table.name);
        }
        continue;
      }
      if (CODED_COLUMN_RE.test(col.name) && !col.comment?.trim()) {
        undocumentedCodedTables.add(table.name);
        if (undocumentedCodedSamples.length < 6) {
          undocumentedCodedSamples.push(`${table.name}.${col.name}`);
        }
      }
      if (DATETIME_TYPE_RE.test(col.type)) {
        timeColumns.push(col.name);
      }
    }

    if (timeColumns.length >= 2 && !tableMetrics.some((m) => Boolean(m.timeColumn?.trim()))) {
      multiTimeTables.push(table.name);
    }
  }

  let ambiguityScore = 100;
  if (undocumentedCodedTables.size > 0) {
    ambiguityScore -= Math.min(45, undocumentedCodedTables.size * 15);
    issues.push({
      severity: undocumentedCodedTables.size >= 3 ? "high" : "medium",
      category: "ambiguity",
      title: `${undocumentedCodedTables.size} 张表存在无注释编码/状态字段`,
      detail: `例如 ${undocumentedCodedSamples.join("、")} 等字段缺少枚举值说明，模型容易把状态码写反或直接空结果。`,
      affectedTables: sortTableNames(undocumentedCodedTables).slice(0, 8),
      suggestedAction: "ai_enum_audit",
    });
  }
  if (multiTimeTables.length > 0) {
    ambiguityScore -= Math.min(30, multiTimeTables.length * 10);
    issues.push({
      severity: "medium",
      category: "ambiguity",
      title: `${multiTimeTables.length} 张表包含多个时间字段但未指定默认统计时间`,
      detail: "同一张表存在下单/支付/更新等多个时间列时，建议在指标口径中明确默认时间列（timeColumn）。",
      affectedTables: sortTableNames(multiTimeTables).slice(0, 8),
      suggestedAction: "ai_metrics",
    });
  }
  if (softDeleteTables.length > 0) {
    ambiguityScore -= Math.min(25, softDeleteTables.length * 12);
    issues.push({
      severity: "medium",
      category: "ambiguity",
      title: `${softDeleteTables.length} 张表存在疑似软删除字段未纳入默认过滤`,
      detail: "检测到 is_deleted / deleted_at 等字段，但该表指标尚无对应的默认过滤条件，查询可能混入已删除记录。",
      affectedTables: sortTableNames(softDeleteTables).slice(0, 8),
      suggestedAction: "ai_metrics",
    });
  }
  ambiguityScore = clampScore(ambiguityScore);

  // 4. Knowledge & verification coverage (20%)
  let coverageScore = 0;
  if (metrics.length > 0) coverageScore += 30;
  if (relations.length > 0 || tables.length <= 1) coverageScore += 20;
  if (examples.length > 0) coverageScore += 15;
  if (benchmarkCounts.verified >= 3) coverageScore += 35;
  else if (benchmarkCounts.verified > 0) coverageScore += 20;
  else if (benchmarkCounts.draft > 0) coverageScore += 10;
  if (schemaStale) coverageScore = Math.max(0, coverageScore - 15);
  coverageScore = clampScore(coverageScore);

  if (metrics.length === 0) {
    issues.push({
      severity: "low",
      category: "coverage",
      title: "尚未配置业务指标口径",
      detail: "为高频指标（如销售额、客单价、活跃用户）配置公式与默认过滤条件可显著减少口径分歧。",
      affectedTables: priorityTables.slice(0, 4).map((t) => t.name),
      suggestedAction: "ai_metrics",
    });
  }
  if (benchmarkCounts.verified === 0) {
    issues.push({
      severity: benchmarkCounts.draft > 0 ? "medium" : "high",
      category: "coverage",
      title:
        benchmarkCounts.draft > 0
          ? `有 ${benchmarkCounts.draft} 道体检草稿题待业务核验转正`
          : "尚未建立已核验的在线金标回归集",
      detail:
        benchmarkCounts.draft > 0
          ? "核验真实查出数字与大白话口径后即可转正为金标，衡量本数据源真实的问数准确率。"
          : "点击「AI 生成体检题」即可零 SQL 门槛快速建立本数据源的初始金标。",
      affectedTables: [],
      suggestedAction:
        benchmarkCounts.draft > 0 ? "verify_benchmarks" : "generate_benchmarks",
    });
  }

  const totalScore = clampScore(
    readabilityScore * 0.35 +
      relationsScore * 0.25 +
      ambiguityScore * 0.2 +
      coverageScore * 0.2,
  );

  return {
    score: totalScore,
    grade: toGrade(totalScore),
    schemaAvailable: true,
    schemaStale,
    tableCount: tables.length,
    columnCount: totalColumns,
    priorityTables,
    dimensions: [
      {
        key: "readability",
        label: "Schema 可读性",
        score: readabilityScore,
        weight: 0.35,
        summary: `表注释 ${tablesWithComments}/${tables.length} · 列注释 ${columnsWithComments}/${totalColumns}`,
      },
      {
        key: "relations",
        label: "关联清晰度",
        score: relationsScore,
        weight: 0.25,
        summary:
          tables.length <= 1
            ? "单表数据源"
            : `已建立关联 ${tables.length - orphanTables.length}/${tables.length} 张表`,
      },
      {
        key: "ambiguity",
        label: "口径清晰度",
        score: ambiguityScore,
        weight: 0.2,
        summary:
          undocumentedCodedTables.size + multiTimeTables.length + softDeleteTables.length === 0
            ? "未发现明显字段歧义风险"
            : `${undocumentedCodedTables.size} 编码缺注释 · ${multiTimeTables.length} 多时间列 · ${softDeleteTables.length} 软删除未过滤`,
      },
      {
        key: "coverage",
        label: "知识与金标覆盖",
        score: coverageScore,
        weight: 0.2,
        summary: `指标 ${metrics.length} · 关联 ${relations.length} · 已核验金标 ${benchmarkCounts.verified}`,
      },
    ],
    issues,
  };
}

/**
 * Identify enabled metrics, relations, and SQL examples whose referenced tables
 * either caused a drifted benchmark or disappeared from the latest schema snapshot.
 */
export function scanStaleSemanticKnowledge(
  db: Db,
  datasourceId: string,
): StaleKnowledgeReport {
  const schemaEntry = loadSchemaEntry(db, datasourceId);
  const schemaTables = new Set<string>();
  if (schemaEntry?.snapshot) {
    for (const table of schemaEntry.snapshot.tables) {
      schemaTables.add(normalizeTableName(table.name));
      schemaTables.add(table.name.trim().toLowerCase());
    }
  }
  const hasSchema = schemaTables.size > 0;

  const driftedBenchmarks = listDatasourceBenchmarks(db, datasourceId, { status: "drifted" });
  const driftedTables = new Set<string>();
  for (const bm of driftedBenchmarks) {
    for (const t of bm.tables) driftedTables.add(normalizeTableName(t));
  }

  const checkTables = (tables: string[]): { missing: string[]; drifted: string[] } => {
    const missing: string[] = [];
    const drifted: string[] = [];
    for (const raw of tables) {
      const norm = normalizeTableName(raw);
      if (!norm) continue;
      if (hasSchema && !schemaTables.has(norm) && !schemaTables.has(raw.trim().toLowerCase())) {
        missing.push(raw);
      } else if (driftedTables.has(norm)) {
        drifted.push(raw);
      }
    }
    return { missing, drifted };
  };

  const staleMetrics: StaleKnowledgeItem[] = [];
  for (const metric of listSemanticMetrics(db, datasourceId, { onlyEnabled: true })) {
    if (!metric.tableName) continue;
    const { missing, drifted } = checkTables([metric.tableName]);
    if (missing.length > 0) {
      staleMetrics.push({
        id: metric.id,
        label: metric.name,
        reason: `引用的主表 ${missing.join(", ")} 已不在最新 Schema 中`,
        affectedTables: missing,
      });
    } else if (drifted.length > 0) {
      staleMetrics.push({
        id: metric.id,
        label: metric.name,
        reason: `关联表 ${drifted.join(", ")} 上存在 Schema 漂移金标`,
        affectedTables: drifted,
      });
    }
  }

  const staleRelations: StaleKnowledgeItem[] = [];
  for (const rel of listSemanticRelations(db, datasourceId, { onlyEnabled: true })) {
    const { missing, drifted } = checkTables([rel.leftTable, rel.rightTable]);
    if (missing.length > 0) {
      staleRelations.push({
        id: rel.id,
        label: `${rel.leftTable}.${rel.leftColumn} → ${rel.rightTable}.${rel.rightColumn}`,
        reason: `关联表 ${missing.join(", ")} 已不在最新 Schema 中`,
        affectedTables: missing,
      });
    } else if (drifted.length > 0) {
      staleRelations.push({
        id: rel.id,
        label: `${rel.leftTable}.${rel.leftColumn} → ${rel.rightTable}.${rel.rightColumn}`,
        reason: `关联表 ${drifted.join(", ")} 上存在 Schema 漂移金标`,
        affectedTables: drifted,
      });
    }
  }

  const staleExamples: StaleKnowledgeItem[] = [];
  for (const example of listSqlExamples(db, datasourceId, { onlyEnabled: true })) {
    const { missing, drifted } = checkTables(example.tables);
    if (missing.length > 0) {
      staleExamples.push({
        id: example.id,
        label: example.question,
        reason: `示例引用表 ${missing.join(", ")} 已不在最新 Schema 中`,
        affectedTables: missing,
      });
    } else if (drifted.length > 0) {
      staleExamples.push({
        id: example.id,
        label: example.question,
        reason: `示例引用表 ${drifted.join(", ")} 上存在 Schema 漂移金标`,
        affectedTables: drifted,
      });
    }
  }

  return {
    metrics: staleMetrics,
    relations: staleRelations,
    examples: staleExamples,
  };
}

/**
 * Aggregate per-datasource runtime signals (runs, first-pass SQL rate, empty results,
 * user feedback), objective readiness, benchmark coverage, and eval trends.
 */
export function getDatasourceHealthOverview(
  db: Db,
  datasourceId: string,
  days = 7,
  now = Date.now(),
): DatasourceHealthOverview {
  const from = now - days * DAY_MS;

  const runRows = db
    .select({
      status: runs.status,
    })
    .from(runs)
    .innerJoin(conversations, eq(runs.conversationId, conversations.id))
    .where(
      and(
        eq(conversations.datasourceId, datasourceId),
        gte(runs.createdAt, from),
        lt(runs.createdAt, now + 1),
      ),
    )
    .all();

  let runOk = 0;
  let runError = 0;
  let runAborted = 0;
  for (const row of runRows) {
    if (row.status === "ok") runOk += 1;
    else if (row.status === "error") runError += 1;
    else if (row.status === "aborted") runAborted += 1;
  }
  const runTerminal = runOk + runError + runAborted;

  // Exclude benchmark/preview queries (runId IS NULL) so evaluation never skews live runtime metrics.
  const auditRows = db
    .select({
      id: queryAudit.id,
      runId: queryAudit.runId,
      status: queryAudit.status,
      rowCount: queryAudit.rowCount,
      createdAt: queryAudit.createdAt,
    })
    .from(queryAudit)
    .where(
      and(
        eq(queryAudit.datasourceId, datasourceId),
        eq(queryAudit.action, "query"),
        isNotNull(queryAudit.runId),
        ne(queryAudit.runId, ""),
        gte(queryAudit.createdAt, from),
        lt(queryAudit.createdAt, now + 1),
      ),
    )
    .all();

  auditRows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

  let queryOk = 0;
  let queryRejected = 0;
  let queryError = 0;
  let queryTimeout = 0;
  let emptyResultCount = 0;
  const byRun = new Map<string, Array<{ status: string }>>();

  for (const row of auditRows) {
    if (row.status === "ok") {
      queryOk += 1;
      if (row.rowCount === 0) emptyResultCount += 1;
    } else if (row.status === "rejected") {
      queryRejected += 1;
    } else if (row.status === "error") {
      queryError += 1;
    } else if (row.status === "timeout") {
      queryTimeout += 1;
    }
    if (row.runId) {
      const list = byRun.get(row.runId) ?? [];
      list.push({ status: row.status });
      byRun.set(row.runId, list);
    }
  }

  let firstPassOkRuns = 0;
  for (const entries of byRun.values()) {
    if (entries[0]?.status === "ok") firstPassOkRuns += 1;
  }
  const runsWithQueries = byRun.size;

  const feedbackRows = db
    .select({
      rating: runFeedback.rating,
    })
    .from(runFeedback)
    .innerJoin(runs, eq(runFeedback.runId, runs.id))
    .innerJoin(conversations, eq(runs.conversationId, conversations.id))
    .where(
      and(
        eq(conversations.datasourceId, datasourceId),
        gte(runFeedback.createdAt, from),
        lt(runFeedback.createdAt, now + 1),
      ),
    )
    .all();

  let positive = 0;
  let negative = 0;
  for (const row of feedbackRows) {
    if (row.rating === 1) positive += 1;
    else if (row.rating === -1) negative += 1;
  }
  const feedbackSummary = getDatasourceFeedbackSummary(db, datasourceId);

  const readiness = computeReadinessCheckup(db, datasourceId, now);
  const benchmarks = getBenchmarkCounts(db, datasourceId);
  const runningEval = findRunningEvalRun(db, datasourceId);
  const completedRuns = findLatestCompletedEvalRuns(db, datasourceId, 2);
  const latestCompletedEvalRun = completedRuns[0] ?? null;
  const previousCompletedEvalRun = completedRuns[1] ?? null;
  const allRecentRuns = listEvalRuns(db, datasourceId, 20);
  const latestEvalRun = runningEval ?? allRecentRuns[0] ?? null;

  const currentSemanticHash = computeSemanticRevisionHash(db, datasourceId);
  const semanticStaleSinceLastEval = Boolean(
    latestCompletedEvalRun &&
      latestCompletedEvalRun.semanticRevisionHash &&
      latestCompletedEvalRun.semanticRevisionHash !== currentSemanticHash,
  );

  const recentTrend = allRecentRuns
    .filter((run) => run.status === "completed")
    .slice(0, 10)
    .reverse()
    .map((run) => ({
      evalRunId: run.id,
      startedAt: run.startedAt,
      passRate: run.passRate,
      passedCases: run.passedCases,
      failedCases: run.failedCases,
      driftedCases: run.driftedCases,
      modelId: run.modelId,
    }));

  const staleKnowledge = scanStaleSemanticKnowledge(db, datasourceId);

  return {
    range: { days, from, to: now },
    readiness,
    benchmarks,
    latestEvalRun,
    latestCompletedEvalRun,
    previousCompletedEvalRun,
    semanticStaleSinceLastEval,
    recentTrend,
    runtime: {
      runs: {
        total: runRows.length,
        ok: runOk,
        error: runError,
        aborted: runAborted,
        successRate: runTerminal === 0 ? 0 : runOk / runTerminal,
      },
      queries: {
        total: auditRows.length,
        ok: queryOk,
        rejected: queryRejected,
        error: queryError,
        timeout: queryTimeout,
        emptyResultCount,
        emptyResultRate: queryOk === 0 ? 0 : emptyResultCount / queryOk,
        firstPassSqlRate: runsWithQueries === 0 ? 0 : firstPassOkRuns / runsWithQueries,
        avgSqlPerRun: runsWithQueries === 0 ? 0 : auditRows.length / runsWithQueries,
      },
      feedback: {
        positive,
        negative,
        pendingNegative: feedbackSummary.pendingNegative,
        pendingPositive: feedbackSummary.pendingPositive,
      },
    },
    staleKnowledge,
  };
}
