import type {
  RunSemanticContext,
  RunSemanticExample,
  RunSemanticMetric,
  RunSemanticRelation,
} from "@datachat/shared";

export interface AnalyzedSemanticMetric {
  metric: RunSemanticMetric;
  adopted: boolean;
  matchedHints: string[];
}

export interface AnalyzedSemanticRelation {
  relation: RunSemanticRelation;
  adopted: boolean;
}

export interface SemanticUsageAnalysis {
  metrics: AnalyzedSemanticMetric[];
  relations: AnalyzedSemanticRelation[];
  examples: RunSemanticExample[];
  adoptedMetricCount: number;
  adoptedRelationCount: number;
  totalCount: number;
}

const SQL_KEYWORDS = new Set([
  "select",
  "from",
  "where",
  "group",
  "by",
  "order",
  "having",
  "limit",
  "as",
  "and",
  "or",
  "not",
  "in",
  "is",
  "null",
  "distinct",
  "case",
  "when",
  "then",
  "else",
  "end",
  "coalesce",
  "nullif",
  "cast",
  "round",
  "abs",
  "if",
  "ifnull",
  "count",
  "sum",
  "avg",
  "max",
  "min",
  "over",
  "partition",
  "decimal",
  "numeric",
  "int",
  "integer",
  "bigint",
  "float",
  "double",
  "varchar",
  "char",
  "text",
  "date",
  "datetime",
  "timestamp",
  "true",
  "false",
]);

const AGG_FUNCTIONS = new Set(["sum", "count", "avg", "max", "min"]);

function normalizeSql(sql: string): string {
  return sql
    .replace(/[`"]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*([(),])\s*/g, "$1")
    .trim();
}

/** Remove `table.` / `alias.` qualifiers so `SUM(o.pay_amount)` aligns with `SUM(orders.pay_amount)`. */
function stripTablePrefixes(normalizedSql: string): string {
  return normalizedSql.replace(/\b[a-z_][a-z0-9_]*\.([a-z_][a-z0-9_]*)/g, "$1");
}

function hasIdentifier(normalizedSql: string, identifier: string): boolean {
  const clean = identifier.replace(/[`"]/g, "").trim().toLowerCase();
  if (!clean) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`).test(normalizedSql)) return true;
  const lastPart = clean.split(".").at(-1);
  if (lastPart && lastPart !== clean) {
    const escapedCol = lastPart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escapedCol}\\b`).test(normalizedSql);
  }
  return false;
}

function extractExpressionTokens(expr: string): {
  aggFuncs: string[];
  columns: string[];
} {
  const normalized = stripTablePrefixes(normalizeSql(expr));
  const withoutLiterals = normalized.replace(/'[^']*'/g, " ");
  const words = withoutLiterals.match(/\b[a-z_][a-z0-9_]*\b/g) ?? [];
  const aggFuncs = new Set<string>();
  const columns = new Set<string>();
  for (const w of words) {
    if (AGG_FUNCTIONS.has(w)) {
      aggFuncs.add(w);
    } else if (!SQL_KEYWORDS.has(w) && !/^\d+$/.test(w)) {
      columns.add(w);
    }
  }
  return { aggFuncs: [...aggFuncs], columns: [...columns] };
}

function expressionMatchesSql(normalizedSql: string, strippedSql: string, expr: string): boolean {
  const normExpr = normalizeSql(expr);
  if (!normExpr) return false;
  const strippedExpr = stripTablePrefixes(normExpr);

  if (normalizedSql.includes(normExpr) || strippedSql.includes(strippedExpr)) {
    return true;
  }

  const { aggFuncs, columns } = extractExpressionTokens(expr);
  if (columns.length === 0 && aggFuncs.length === 0) return false;

  const aggOk = aggFuncs.length === 0 || aggFuncs.some((fn) => hasIdentifier(strippedSql, fn));
  const colsOk = columns.length === 0 || columns.every((col) => hasIdentifier(strippedSql, col));
  return aggOk && colsOk;
}

function filterMatchesSql(strippedSql: string, filter: string): boolean {
  const normFilter = stripTablePrefixes(normalizeSql(filter));
  if (!normFilter) return false;
  if (strippedSql.includes(normFilter)) return true;

  const { columns } = extractExpressionTokens(filter);
  if (columns.length === 0 || !columns.every((col) => hasIdentifier(strippedSql, col))) {
    return false;
  }
  const literals = [
    ...normFilter.matchAll(/'([^']+)'/g),
  ].map((m) => m[1] ?? "");
  const numbers = normFilter.match(/\b\d+\b/g) ?? [];
  const values = [...literals, ...numbers].filter(Boolean);
  if (values.length === 0) return true;
  return values.some((val) => strippedSql.includes(val));
}

function analyzeMetric(
  metric: RunSemanticMetric,
  normalizedSqls: Array<{ norm: string; stripped: string }>,
): AnalyzedSemanticMetric {
  if (normalizedSqls.length === 0) {
    return { metric, adopted: false, matchedHints: [] };
  }

  let bestHints: string[] = [];
  let adopted = false;

  for (const entry of normalizedSqls) {
    const tableOk = !metric.tableName || hasIdentifier(entry.norm, metric.tableName);
    if (!tableOk) continue;

    const exprOk = expressionMatchesSql(entry.norm, entry.stripped, metric.sqlExpression);
    if (!exprOk) continue;

    adopted = true;
    const hints = ["公式"];
    if (
      metric.defaultFilters.length > 0 &&
      metric.defaultFilters.every((filter) => filterMatchesSql(entry.stripped, filter))
    ) {
      hints.push("默认过滤");
    }
    if (metric.timeColumn && hasIdentifier(entry.stripped, metric.timeColumn)) {
      hints.push("时间列");
    }
    if (hints.length > bestHints.length) {
      bestHints = hints;
    }
  }

  return { metric, adopted, matchedHints: bestHints };
}

function analyzeRelation(
  relation: RunSemanticRelation,
  normalizedSqls: Array<{ norm: string; stripped: string }>,
): AnalyzedSemanticRelation {
  if (normalizedSqls.length === 0) {
    return { relation, adopted: false };
  }
  const adopted = normalizedSqls.some(
    (entry) =>
      hasIdentifier(entry.norm, relation.leftTable) &&
      hasIdentifier(entry.norm, relation.rightTable) &&
      hasIdentifier(entry.stripped, relation.leftColumn) &&
      hasIdentifier(entry.stripped, relation.rightColumn),
  );
  return { relation, adopted };
}

export function analyzeSemanticUsage(
  semantic: RunSemanticContext | null | undefined,
  sqls: string[],
): SemanticUsageAnalysis {
  if (!semantic) {
    return {
      metrics: [],
      relations: [],
      examples: [],
      adoptedMetricCount: 0,
      adoptedRelationCount: 0,
      totalCount: 0,
    };
  }

  const normalizedSqls = sqls
    .map((s) => normalizeSql(s))
    .filter(Boolean)
    .map((norm) => ({ norm, stripped: stripTablePrefixes(norm) }));

  const metrics = semantic.metrics
    .map((m) => analyzeMetric(m, normalizedSqls))
    .sort((a, b) => Number(b.adopted) - Number(a.adopted));

  const relations = semantic.relations
    .map((r) => analyzeRelation(r, normalizedSqls))
    .sort((a, b) => Number(b.adopted) - Number(a.adopted));

  const examples = semantic.examples ?? [];
  const adoptedMetricCount = metrics.filter((m) => m.adopted).length;
  const adoptedRelationCount = relations.filter((r) => r.adopted).length;
  const totalCount = metrics.length + relations.length + examples.length;

  return {
    metrics,
    relations,
    examples,
    adoptedMetricCount,
    adoptedRelationCount,
    totalCount,
  };
}
