import type {
  SchemaColumn,
  SchemaSnapshot,
  SchemaTable,
} from "../agent/datasource/introspect.js";
import type { Db } from "../db/client.js";
import {
  listSemanticMetrics,
  listSemanticRelations,
} from "../db/repositories/semantic-layer.js";
import { normalizeValue, type QueryResultSet } from "../eval/compare.js";
import { computeReadinessCheckup } from "./datasource-health.js";

export type ReadinessAssistKind = "comments" | "enum_audit" | "metrics" | "relations";

export interface CommentMismatchItem {
  table: string;
  column: string;
  currentComment: string | null;
  observedValues: string[];
  issue: string;
  suggestion: string;
}

export interface TableCommentSuggestion {
  table: string;
  currentComment: string | null;
  suggestedComment: string;
  reason: string;
  ddl: string;
}

export interface ColumnCommentSuggestion {
  table: string;
  column: string;
  columnType: string;
  currentComment: string | null;
  suggestedComment: string;
  observedSample: string[];
  reason: string;
  ddl: string;
}

export interface MetricAssistDraft {
  name: string;
  synonyms: string[];
  description: string | null;
  sqlExpression: string;
  tableName: string | null;
  defaultFilters: string[];
  timeColumn: string | null;
  unit: string | null;
  reason: string;
}

export interface RelationAssistDraft {
  leftTable: string;
  leftColumn: string;
  rightTable: string;
  rightColumn: string;
  joinType: "inner" | "left" | "right";
  description: string | null;
  reason: string;
}

export interface ReadinessAssistResult {
  kind: ReadinessAssistKind;
  analyzedTables: string[];
  summary: string;
  priorityNotes: string[];
  commentMismatches: CommentMismatchItem[];
  tableSuggestions: TableCommentSuggestion[];
  columnSuggestions: ColumnCommentSuggestion[];
  metricDrafts: MetricAssistDraft[];
  relationDrafts: RelationAssistDraft[];
  combinedDdl: string | null;
}

interface CodedSample {
  table: string;
  column: string;
  comment: string | null;
  values: Array<{ value: string; count: number }>;
}

interface TableSampleContext {
  table: SchemaTable;
  sampleColumns: string[];
  sampleRows: unknown[][];
  codedSamples: CodedSample[];
}

const CODED_COLUMN_RE =
  /(^|_)(status|state|type|kind|flag|code|level|mode|channel|source)$/i;

function escapeSqlComment(raw: string): string {
  return raw.replace(/\r?\n+/g, " ").trim().replace(/'/g, "''");
}

function quoteMysqlIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

function quoteDoubleIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function formatPgTableRef(table: SchemaTable): string {
  if (table.name.includes(".")) {
    return table.name
      .split(".")
      .map((part) => quoteDoubleIdent(part))
      .join(".");
  }
  return table.schema
    ? `${quoteDoubleIdent(table.schema)}.${quoteDoubleIdent(table.name)}`
    : quoteDoubleIdent(table.name);
}

function formatMysqlTableRef(table: SchemaTable): string {
  if (table.name.includes(".")) {
    return table.name
      .split(".")
      .map((part) => quoteMysqlIdent(part))
      .join(".");
  }
  return quoteMysqlIdent(table.name);
}

function formatMysqlDefaultClause(column: SchemaColumn): string {
  if (column.defaultValue === null || column.defaultValue === undefined) return "";
  const def = column.defaultValue.trim();
  if (!def) return " DEFAULT ''";
  if (
    /^(?:CURRENT_TIMESTAMP(?:\(\d*\))?|NULL)$/i.test(def) ||
    /^-?\d+(?:\.\d+)?$/.test(def) ||
    (def.startsWith("'") && def.endsWith("'"))
  ) {
    return ` DEFAULT ${def}`;
  }
  return ` DEFAULT '${escapeSqlComment(def)}'`;
}

/**
 * Deterministically build a syntax-valid COMMENT DDL statement from cached schema
 * metadata so LLMs never hallucinate column types or unsafe DDL syntax.
 */
export function buildTableCommentDdl(
  datasourceType: string,
  table: SchemaTable,
  suggestedComment: string,
): string {
  const escaped = escapeSqlComment(suggestedComment);
  if (datasourceType === "mysql") {
    return `ALTER TABLE ${formatMysqlTableRef(table)} COMMENT = '${escaped}';`;
  }
  if (datasourceType === "postgres") {
    return `COMMENT ON TABLE ${formatPgTableRef(table)} IS '${escaped}';`;
  }
  return `COMMENT ON TABLE ${table.name} IS '${escaped}';`;
}

/**
 * Deterministically build a syntax-valid column comment DDL statement from cached
 * schema metadata. Note: MySQL MODIFY COLUMN preserves type/nullability/default.
 */
export function buildColumnCommentDdl(
  datasourceType: string,
  table: SchemaTable,
  column: SchemaColumn,
  suggestedComment: string,
): string {
  const escaped = escapeSqlComment(suggestedComment);
  if (datasourceType === "mysql") {
    const nullClause = column.nullable ? "NULL" : "NOT NULL";
    const defaultClause = formatMysqlDefaultClause(column);
    return `ALTER TABLE ${formatMysqlTableRef(table)} MODIFY COLUMN ${quoteMysqlIdent(column.name)} ${column.type} ${nullClause}${defaultClause} COMMENT '${escaped}';`;
  }
  if (datasourceType === "postgres") {
    return `COMMENT ON COLUMN ${formatPgTableRef(table)}.${quoteDoubleIdent(column.name)} IS '${escaped}';`;
  }
  return `COMMENT ON COLUMN ${table.name}.${column.name} IS '${escaped}';`;
}

function quoteIdentForQuery(datasourceType: string, ident: string): string {
  if (datasourceType === "mysql") return quoteMysqlIdent(ident);
  if (datasourceType === "postgres" || datasourceType === "sqlite") {
    return quoteDoubleIdent(ident);
  }
  return ident;
}

function quoteTableForQuery(datasourceType: string, table: SchemaTable): string {
  if (datasourceType === "mysql") return formatMysqlTableRef(table);
  if (datasourceType === "postgres" || datasourceType === "sqlite") {
    return quoteDoubleIdent(table.name);
  }
  return table.name;
}

function formatSampleCell(cell: unknown): string {
  const normalized = normalizeValue(cell);
  if (normalized === null) return "NULL";
  if (typeof normalized === "object") return JSON.stringify(normalized);
  const str = String(normalized);
  return str.length > 48 ? `${str.slice(0, 47)}…` : str;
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

function compactSchemaOverview(snapshot: SchemaSnapshot): string {
  return snapshot.tables
    .slice(0, 40)
    .map((table) => {
      const cols = table.columns
        .slice(0, 20)
        .map((c) => `${c.name}:${c.type}${c.comment ? `[${c.comment}]` : ""}`)
        .join(", ");
      const fks =
        table.foreignKeys.length > 0
          ? ` | FK: ${table.foreignKeys
              .map((fk) => `${fk.columns.join(",")}->${fk.referencedTable}(${fk.referencedColumns.join(",")})`)
              .join("; ")}`
          : "";
      return `- ${table.name}${table.comment ? ` (${table.comment})` : ""}${table.rowEstimate !== null ? ` ~${table.rowEstimate}行` : ""}: ${cols}${fks}`;
    })
    .join("\n");
}

function formatTableSampleForPrompt(ctx: TableSampleContext): string {
  const lines: string[] = [
    `### 表 ${ctx.table.name}${ctx.table.comment ? `（当前表注释：${ctx.table.comment}）` : "（无表注释）"}`,
    "列定义：",
    ...ctx.table.columns.map(
      (c) =>
        `- ${c.name} (${c.type}, ${c.nullable ? "NULL" : "NOT NULL"}${c.defaultValue !== null ? `, default=${c.defaultValue}` : ""})${c.comment ? `：${c.comment}` : "：无注释"}`,
    ),
  ];

  if (ctx.sampleRows.length > 0 && ctx.sampleColumns.length > 0) {
    lines.push(`前 ${ctx.sampleRows.length} 行真实数据样例（列：${ctx.sampleColumns.join(", ")}）：`);
    for (const row of ctx.sampleRows) {
      lines.push(`  [${row.map(formatSampleCell).join(" | ")}]`);
    }
  } else {
    lines.push("（未采集到行数据样例或表为空）");
  }

  if (ctx.codedSamples.length > 0) {
    lines.push("编码/状态字段真实枚举分布：");
    for (const sample of ctx.codedSamples) {
      const dist = sample.values.map((v) => `${v.value}(${v.count})`).join(", ");
      lines.push(
        `- ${sample.column}（原注释：${sample.comment ?? "无"}）：${dist || "无非空值"}`,
      );
    }
  }
  return lines.join("\n");
}

const ASSIST_PROMPT_BASE = `你是 DataChat 的数据资产治理与 Ask-Data 就绪度顾问。
你将看到数据源的 Schema 定义、已有语义层配置，以及通过只读查询采样得到的真实行样例与编码字段枚举分布。
请只输出符合要求的 JSON 对象，不要包含 Markdown 说明或代码块以外的废话。
通用约束：
1. 只能使用给定 Schema 中真实存在的表名和列名，严禁臆造表名或字段名。
2. 仅输出当前诊断模式要求返回的字段，不要顺带输出其他诊断模式的内容。`;

const ASSIST_PROMPTS_BY_KIND: Record<ReadinessAssistKind, string> = {
  comments: `${ASSIST_PROMPT_BASE}

当前模式：comments（补全表/列注释）
职责范围：只找出缺失注释、注释过于简略或仅重复英文字段名的表和列，并给出精准的中文业务注释建议（用于生成注释 DDL）。不要进行枚举矛盾审计，也不要输出指标草稿或表关联推荐。

输出 JSON 结构：
{
  "summary": "1-2句中文总结当前注释覆盖情况与优先完善的表",
  "priorityNotes": ["建议优先补全注释的表或字段说明"],
  "tableSuggestions": [
    {
      "table": "order_item",
      "suggestedComment": "订单商品明细表",
      "reason": "当前缺少表注释"
    }
  ],
  "columnSuggestions": [
    {
      "table": "orders",
      "column": "pay_amount",
      "suggestedComment": "实付金额（元，扣除优惠与退款后金额）",
      "reason": "结合采样值与字段用途补充精准中文说明"
    }
  ]
}
约束：
- 只输出确实缺少注释或注释含糊的表和列；建议注释要简洁准确（<= 60字），切忌照抄列名。`,

  enum_audit: `${ASSIST_PROMPT_BASE}

当前模式：enum_audit（核查编码与注释一致性）
职责范围：只专注核查编码/状态/类型字段及单位字段——对比「原注释」与「真实采样值/枚举分布」是否存在矛盾（例如注释写了 0/1 但库里实际是 10/20/50 或英文字符串、注释单位写分但实际带小数像元、注释遗漏关键枚举值），放入 commentMismatches，并在 columnSuggestions 中仅给出这些编码/矛盾列的完整准确新注释（用于生成纠正 DDL）。不要输出指标草稿、表关联或非编码普通列的注释建议。

输出 JSON 结构：
{
  "summary": "1-2句中文总结当前编码/状态注释一致性检查结果",
  "priorityNotes": ["最需要核实或修正的枚举/单位问题提示"],
  "commentMismatches": [
    {
      "table": "orders",
      "column": "order_status",
      "issue": "注释写了 1=已支付，但库中实际值为 10/20/30/50",
      "suggestion": "核实业务枚举定义并同步更新字段注释与指标口径"
    }
  ],
  "columnSuggestions": [
    {
      "table": "orders",
      "column": "pay_status",
      "suggestedComment": "支付状态（0未支付 1已支付 3部分退款）",
      "reason": "结合真实采样枚举分布补充完整枚举说明"
    }
  ]
}`,

  metrics: `${ASSIST_PROMPT_BASE}

当前模式：metrics（推荐业务指标口径）
职责范围：只根据核心业务表、多时间列以及真实采样的状态枚举分布，推荐 1-4 条最能消除静默歧义的核心业务指标口径草稿。不要输出注释修正、DDL 建议或表关联草稿。

输出 JSON 结构：
{
  "summary": "1-2句中文总结当前指标口径覆盖缺口与推荐重点",
  "priorityNotes": ["说明优先沉淀哪些指标口径及默认时间列/过滤条件依据"],
  "metricDrafts": [
    {
      "name": "有效成交额（GMV）",
      "synonyms": ["销售额", "成交总额"],
      "description": "已支付且未取消订单的实付金额总和",
      "sqlExpression": "SUM(orders.pay_amount)",
      "tableName": "orders",
      "defaultFilters": ["orders.pay_status IN (1, 3)", "orders.order_status <> 50"],
      "timeColumn": "orders.pay_time",
      "unit": "元",
      "reason": "orders 表同时存在多个状态和时间字段，固化主口径可消除全库大部分静默分歧"
    }
  ]
}
约束：
- metricDrafts 里的 defaultFilters 必须严格依据真实采样的枚举值来写，不要猜测未出现的值；每批给出 1-4 条最核心指标即可。`,

  relations: `${ASSIST_PROMPT_BASE}

当前模式：relations（推荐标准表关联）
职责范围：只分析全库表结构、外键线索与孤岛表，推荐缺失的标准表关联（JOIN 路径），不要重复已配置的关系，也不要输出注释建议、枚举核查或指标草稿。

输出 JSON 结构：
{
  "summary": "1-2句中文总结当前表关联完整度与孤岛表情况",
  "priorityNotes": ["优先补充的核心多表关联路径说明"],
  "relationDrafts": [
    {
      "leftTable": "order_item",
      "leftColumn": "order_id",
      "rightTable": "orders",
      "rightColumn": "id",
      "joinType": "left",
      "description": "订单明细关联主订单",
      "reason": "根据字段命名推理标准主外键关联"
    }
  ]
}`,
};

export interface AssistReadinessDeps {
  db: Db;
  datasourceId: string;
  datasourceType: string;
  schema: SchemaSnapshot;
  kind: ReadinessAssistKind;
  requestedTables?: string[];
  runSampleQuery: (sql: string) => Promise<QueryResultSet>;
  runLlmPrompt: (systemPrompt: string, userPrompt: string) => Promise<string>;
}

export async function assistDatasourceReadiness(
  deps: AssistReadinessDeps,
): Promise<ReadinessAssistResult> {
  const { db, datasourceId, datasourceType, schema, kind } = deps;
  const tableMap = new Map<string, SchemaTable>(
    schema.tables.map((t) => [t.name.toLowerCase(), t]),
  );

  const readiness = computeReadinessCheckup(db, datasourceId);
  const existingMetrics = listSemanticMetrics(db, datasourceId);
  const existingRelations = listSemanticRelations(db, datasourceId);

  // Select up to 5 target tables: explicit request first, else priorityTables from checkup.
  const targetTables: SchemaTable[] = [];
  if (deps.requestedTables && deps.requestedTables.length > 0) {
    for (const name of deps.requestedTables.slice(0, 5)) {
      const found = tableMap.get(name.trim().toLowerCase());
      if (found && !targetTables.includes(found)) targetTables.push(found);
    }
  }
  if (targetTables.length === 0) {
    for (const pt of readiness.priorityTables.slice(0, 4)) {
      const found = tableMap.get(pt.name.toLowerCase());
      if (found && !targetTables.includes(found)) targetTables.push(found);
    }
  }
  if (targetTables.length === 0) {
    targetTables.push(...schema.tables.slice(0, 4));
  }

  const sampleContexts: TableSampleContext[] = [];
  const codedObservedMap = new Map<string, string[]>();

  if (kind !== "relations") {
    let remainingCodedBudget = kind === "metrics" ? 6 : 8;
    for (const table of targetTables) {
      const sampleColumns = table.columns.slice(0, 15).map((c) => c.name);
      let sampleRows: unknown[][] = [];

      if (kind === "comments" || kind === "enum_audit") {
        if (sampleColumns.length > 0) {
          const selectCols = sampleColumns
            .map((col) => quoteIdentForQuery(datasourceType, col))
            .join(", ");
          const sql = `SELECT ${selectCols} FROM ${quoteTableForQuery(datasourceType, table)} LIMIT 5`;
          try {
            const res = await deps.runSampleQuery(sql);
            sampleRows = res.rows.slice(0, 5);
          } catch {
            sampleRows = [];
          }
        }
      }

      const codedSamples: CodedSample[] = [];
      // Prioritize uncommented coded columns first, then commented coded columns (for mismatch audit).
      const codedColumns = [
        ...table.columns.filter((c) => CODED_COLUMN_RE.test(c.name) && !c.comment?.trim()),
        ...table.columns.filter((c) => CODED_COLUMN_RE.test(c.name) && Boolean(c.comment?.trim())),
      ];

      for (const col of codedColumns) {
        if (remainingCodedBudget <= 0) break;
        remainingCodedBudget -= 1;
        const qCol = quoteIdentForQuery(datasourceType, col.name);
        const qTable = quoteTableForQuery(datasourceType, table);
        const sql = `SELECT ${qCol} AS val, COUNT(*) AS cnt FROM ${qTable} GROUP BY ${qCol} ORDER BY cnt DESC LIMIT 10`;
        try {
          const res = await deps.runSampleQuery(sql);
          const values = res.rows.map((row) => ({
            value: formatSampleCell(row[0]),
            count: Number(normalizeValue(row[1]) ?? 0),
          }));
          codedSamples.push({
            table: table.name,
            column: col.name,
            comment: col.comment,
            values,
          });
          codedObservedMap.set(
            `${table.name.toLowerCase()}.${col.name.toLowerCase()}`,
            values.map((v) => `${v.value} (${v.count})`),
          );
        } catch {
          // Graceful degradation when a table/column fails sampling.
        }
      }

      // Also keep sample values from the 5-row preview for non-coded columns.
      if (sampleRows.length > 0) {
        sampleColumns.forEach((colName, idx) => {
          const key = `${table.name.toLowerCase()}.${colName.toLowerCase()}`;
          if (!codedObservedMap.has(key)) {
            const vals = [
              ...new Set(sampleRows.map((row) => formatSampleCell(row[idx]))),
            ].slice(0, 5);
            codedObservedMap.set(key, vals);
          }
        });
      }

      sampleContexts.push({
        table,
        sampleColumns,
        sampleRows,
        codedSamples,
      });
    }
  }

  const modePromptTitle: Record<ReadinessAssistKind, string> = {
    comments: "重点任务：补充缺失的表/字段注释，核对现有注释是否与采样数据矛盾，并产出精准注释建议。",
    enum_audit: "重点任务：核查编码/状态字段的真实枚举值，指出注释与数据对不上的地方，并补全状态值注释说明。",
    metrics: "重点任务：根据表结构、多时间列和真实状态枚举分布，推荐最核心的业务指标口径草稿（含默认过滤条件和统计时间列）。",
    relations: "重点任务：分析全库表结构与孤岛表，推荐缺失的标准表关联（JOIN 路径）。",
  };

  const userPrompt = [
    `诊断模式：${kind}（方言：${datasourceType}）`,
    modePromptTitle[kind],
    "",
    "## 全库 Schema 概览",
    compactSchemaOverview(schema),
    ...(existingMetrics.length > 0
      ? [
          "",
          "## 已配置的指标口径",
          ...existingMetrics.map(
            (m) =>
              `- ${m.name} (${m.tableName ?? "通用"}): ${m.sqlExpression} | filters=${m.defaultFilters.join(", ")}`,
          ),
        ]
      : []),
    ...(existingRelations.length > 0
      ? [
          "",
          "## 已配置的表关联",
          ...existingRelations.map(
            (r) => `- ${r.leftTable}.${r.leftColumn} -> ${r.rightTable}.${r.rightColumn}`,
          ),
        ]
      : []),
    ...(sampleContexts.length > 0
      ? [
          "",
          "## 重点表详细定义与只读采样数据",
          ...sampleContexts.map(formatTableSampleForPrompt),
        ]
      : []),
  ].join("\n");

  const raw = await deps.runLlmPrompt(ASSIST_PROMPTS_BY_KIND[kind], userPrompt);
  const parsed = parseJsonObject(raw) ?? {};

  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim()
      : "已完成当前数据源结构与采样数据的诊断分析。";

  const priorityNotes = Array.isArray(parsed.priorityNotes)
    ? parsed.priorityNotes
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 6)
    : [];

  const commentMismatches: CommentMismatchItem[] = [];
  const mismatchKeySet = new Set<string>();
  if (kind === "enum_audit" && Array.isArray(parsed.commentMismatches)) {
    for (const rawItem of parsed.commentMismatches) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const tableName = typeof item.table === "string" ? item.table.trim() : "";
      const colName = typeof item.column === "string" ? item.column.trim() : "";
      const issue = typeof item.issue === "string" ? item.issue.trim() : "";
      const suggestion = typeof item.suggestion === "string" ? item.suggestion.trim() : "";
      const table = tableMap.get(tableName.toLowerCase());
      const col = table?.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
      if (!table || !col || !issue) continue;
      const key = `${table.name.toLowerCase()}.${col.name.toLowerCase()}`;
      mismatchKeySet.add(key);
      commentMismatches.push({
        table: table.name,
        column: col.name,
        currentComment: col.comment,
        observedValues: codedObservedMap.get(key) ?? [],
        issue,
        suggestion: suggestion || "核实业务定义后更新注释与指标口径",
      });
    }
  }

  const tableSuggestions: TableCommentSuggestion[] = [];
  if (kind === "comments" && Array.isArray(parsed.tableSuggestions)) {
    for (const rawItem of parsed.tableSuggestions) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const tableName = typeof item.table === "string" ? item.table.trim() : "";
      const suggestedComment =
        typeof item.suggestedComment === "string" ? item.suggestedComment.trim() : "";
      const reason = typeof item.reason === "string" ? item.reason.trim() : "";
      const table = tableMap.get(tableName.toLowerCase());
      if (!table || !suggestedComment) continue;
      tableSuggestions.push({
        table: table.name,
        currentComment: table.comment,
        suggestedComment,
        reason: reason || "补充表业务含义",
        ddl: buildTableCommentDdl(datasourceType, table, suggestedComment),
      });
    }
  }

  const columnSuggestions: ColumnCommentSuggestion[] = [];
  if ((kind === "comments" || kind === "enum_audit") && Array.isArray(parsed.columnSuggestions)) {
    for (const rawItem of parsed.columnSuggestions) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const tableName = typeof item.table === "string" ? item.table.trim() : "";
      const colName = typeof item.column === "string" ? item.column.trim() : "";
      const suggestedComment =
        typeof item.suggestedComment === "string" ? item.suggestedComment.trim() : "";
      const reason = typeof item.reason === "string" ? item.reason.trim() : "";
      const table = tableMap.get(tableName.toLowerCase());
      const col = table?.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
      if (!table || !col || !suggestedComment) continue;
      const key = `${table.name.toLowerCase()}.${col.name.toLowerCase()}`;
      if (kind === "enum_audit" && !CODED_COLUMN_RE.test(col.name) && !mismatchKeySet.has(key)) {
        continue;
      }
      columnSuggestions.push({
        table: table.name,
        column: col.name,
        columnType: col.type,
        currentComment: col.comment,
        suggestedComment,
        observedSample: codedObservedMap.get(key) ?? [],
        reason: reason || "结合采样值补充字段说明",
        ddl: buildColumnCommentDdl(datasourceType, table, col, suggestedComment),
      });
    }
  }

  const metricDrafts: MetricAssistDraft[] = [];
  if (kind === "metrics" && Array.isArray(parsed.metricDrafts)) {
    for (const rawItem of parsed.metricDrafts) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const sqlExpression =
        typeof item.sqlExpression === "string" ? item.sqlExpression.trim() : "";
      if (!name || !sqlExpression) continue;
      const rawTable = typeof item.tableName === "string" ? item.tableName.trim() : "";
      const table = rawTable ? tableMap.get(rawTable.toLowerCase()) : undefined;
      metricDrafts.push({
        name,
        synonyms: Array.isArray(item.synonyms)
          ? item.synonyms.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
          : [],
        description:
          typeof item.description === "string" && item.description.trim()
            ? item.description.trim()
            : null,
        sqlExpression,
        tableName: table ? table.name : null,
        defaultFilters: Array.isArray(item.defaultFilters)
          ? item.defaultFilters.filter(
              (s): s is string => typeof s === "string" && Boolean(s.trim()),
            )
          : [],
        timeColumn:
          typeof item.timeColumn === "string" && item.timeColumn.trim()
            ? item.timeColumn.trim()
            : null,
        unit: typeof item.unit === "string" && item.unit.trim() ? item.unit.trim() : null,
        reason:
          typeof item.reason === "string" && item.reason.trim()
            ? item.reason.trim()
            : "AI 推荐核心业务口径",
      });
    }
  }

  const relationDrafts: RelationAssistDraft[] = [];
  if (kind === "relations" && Array.isArray(parsed.relationDrafts)) {
    for (const rawItem of parsed.relationDrafts) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const leftName = typeof item.leftTable === "string" ? item.leftTable.trim() : "";
      const leftColName = typeof item.leftColumn === "string" ? item.leftColumn.trim() : "";
      const rightName = typeof item.rightTable === "string" ? item.rightTable.trim() : "";
      const rightColName = typeof item.rightColumn === "string" ? item.rightColumn.trim() : "";
      const leftTable = tableMap.get(leftName.toLowerCase());
      const rightTable = tableMap.get(rightName.toLowerCase());
      const leftCol = leftTable?.columns.find(
        (c) => c.name.toLowerCase() === leftColName.toLowerCase(),
      );
      const rightCol = rightTable?.columns.find(
        (c) => c.name.toLowerCase() === rightColName.toLowerCase(),
      );
      if (!leftTable || !rightTable || !leftCol || !rightCol) continue;
      const joinType =
        item.joinType === "inner" || item.joinType === "right" ? item.joinType : "left";
      relationDrafts.push({
        leftTable: leftTable.name,
        leftColumn: leftCol.name,
        rightTable: rightTable.name,
        rightColumn: rightCol.name,
        joinType,
        description:
          typeof item.description === "string" && item.description.trim()
            ? item.description.trim()
            : null,
        reason:
          typeof item.reason === "string" && item.reason.trim()
            ? item.reason.trim()
            : "补全多表关联路径",
      });
    }
  }

  const ddlLines = [
    ...tableSuggestions.map((item) => item.ddl),
    ...columnSuggestions.map((item) => item.ddl),
  ];
  const combinedDdl =
    ddlLines.length > 0
      ? [
          "-- DataChat 为只读访问，以下注释更新脚本仅供管理员/DBA 在目标库核对后执行；",
          ...(datasourceType === "mysql"
            ? ["-- 注意：MySQL MODIFY COLUMN 请按需核对自增（AUTO_INCREMENT）或字符集等扩展属性；"]
            : []),
          "-- 执行完成后请在 DataChat 中「刷新 Schema」以同步最新注释。",
          "",
          ...ddlLines,
        ].join("\n")
      : null;

  return {
    kind,
    analyzedTables: targetTables.map((t) => t.name),
    summary,
    priorityNotes,
    commentMismatches,
    tableSuggestions,
    columnSuggestions,
    metricDrafts,
    relationDrafts,
    combinedDdl,
  };
}
