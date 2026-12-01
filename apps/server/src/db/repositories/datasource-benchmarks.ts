import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { Db } from "../client.js";
import {
  datasourceBenchmarks,
  datasourceEvalResults,
  datasourceEvalRuns,
} from "../schema.js";

export type BenchmarkCategory =
  | "summary"
  | "ranking"
  | "trend"
  | "join"
  | "filter"
  | "metric"
  | "other";

export type BenchmarkStatus = "draft" | "verified" | "drifted" | "archived";
export type BenchmarkSource = "checkup_ai" | "manual" | "feedback_fix" | "feedback_up";
export type EvalRunTrigger = "manual" | "checkup" | "schedule";
export type EvalRunStatus = "running" | "completed" | "failed" | "cancelled";
export type EvalResultStatus = "passed" | "failed" | "drifted" | "error";

export interface BenchmarkPreviewSnapshot {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  executedAt: number;
}

export interface EvalDiffSnapshot {
  reason: string;
  detail: string;
  expectedSample?: unknown[][];
  actualSample?: unknown[][];
}

export interface DatasourceBenchmarkDto {
  id: string;
  datasourceId: string;
  question: string;
  referenceSql: string;
  explanation: string | null;
  category: BenchmarkCategory;
  ordered: boolean;
  status: BenchmarkStatus;
  source: BenchmarkSource;
  sourceRunId: string | null;
  sourceExampleId: string | null;
  tables: string[];
  lastPreview: BenchmarkPreviewSnapshot | null;
  lastEvalStatus: EvalResultStatus | null;
  lastEvalAt: number | null;
  verifiedBy: string | null;
  verifiedAt: number | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface BenchmarkCounts {
  total: number;
  draft: number;
  verified: number;
  drifted: number;
  archived: number;
}

export interface DatasourceEvalRunDto {
  id: string;
  datasourceId: string;
  trigger: EvalRunTrigger;
  status: EvalRunStatus;
  modelId: string | null;
  semanticRevisionHash: string | null;
  totalCases: number;
  verifiedCases: number;
  passedCases: number;
  failedCases: number;
  driftedCases: number;
  passRate: number | null;
  improvedCount: number;
  regressedCount: number;
  durationMs: number | null;
  error: string | null;
  createdBy: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface DatasourceEvalResultDto {
  id: string;
  evalRunId: string;
  benchmarkId: string;
  question: string;
  referenceSql: string;
  generatedSql: string | null;
  status: EvalResultStatus;
  failureReason: string | null;
  errorMessage: string | null;
  diff: EvalDiffSnapshot | null;
  prevStatus: EvalResultStatus | null;
  durationMs: number;
  createdAt: number;
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function parseTables(raw: string): string[] {
  const parsed = parseJson<unknown>(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function toBenchmarkDto(row: typeof datasourceBenchmarks.$inferSelect): DatasourceBenchmarkDto {
  return {
    id: row.id,
    datasourceId: row.datasourceId,
    question: row.question,
    referenceSql: row.referenceSql,
    explanation: row.explanation,
    category: row.category,
    ordered: row.ordered === 1,
    status: row.status,
    source: row.source,
    sourceRunId: row.sourceRunId,
    sourceExampleId: row.sourceExampleId,
    tables: parseTables(row.tablesJson),
    lastPreview: parseJson<BenchmarkPreviewSnapshot>(row.lastPreviewJson),
    lastEvalStatus: row.lastEvalStatus,
    lastEvalAt: row.lastEvalAt,
    verifiedBy: row.verifiedBy,
    verifiedAt: row.verifiedAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toEvalRunDto(row: typeof datasourceEvalRuns.$inferSelect): DatasourceEvalRunDto {
  return {
    id: row.id,
    datasourceId: row.datasourceId,
    trigger: row.trigger,
    status: row.status,
    modelId: row.modelId,
    semanticRevisionHash: row.semanticRevisionHash,
    totalCases: row.totalCases,
    verifiedCases: row.verifiedCases,
    passedCases: row.passedCases,
    failedCases: row.failedCases,
    driftedCases: row.driftedCases,
    passRate: row.passRate === null ? null : row.passRate / 10_000,
    improvedCount: row.improvedCount,
    regressedCount: row.regressedCount,
    durationMs: row.durationMs,
    error: row.error,
    createdBy: row.createdBy,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

function toEvalResultDto(row: typeof datasourceEvalResults.$inferSelect): DatasourceEvalResultDto {
  return {
    id: row.id,
    evalRunId: row.evalRunId,
    benchmarkId: row.benchmarkId,
    question: row.question,
    referenceSql: row.referenceSql,
    generatedSql: row.generatedSql,
    status: row.status,
    failureReason: row.failureReason,
    errorMessage: row.errorMessage,
    diff: parseJson<EvalDiffSnapshot>(row.diffJson),
    prevStatus: (row.prevStatus as EvalResultStatus | null) ?? null,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
  };
}

export function listDatasourceBenchmarks(
  db: Db,
  datasourceId: string,
  options?: { status?: BenchmarkStatus | "all"; ids?: string[] },
): DatasourceBenchmarkDto[] {
  const conditions: SQL[] = [eq(datasourceBenchmarks.datasourceId, datasourceId)];
  if (options?.status && options.status !== "all") {
    conditions.push(eq(datasourceBenchmarks.status, options.status));
  }
  if (options?.ids && options.ids.length > 0) {
    conditions.push(inArray(datasourceBenchmarks.id, options.ids));
  }
  return db
    .select()
    .from(datasourceBenchmarks)
    .where(and(...conditions))
    .orderBy(desc(datasourceBenchmarks.updatedAt), desc(datasourceBenchmarks.id))
    .all()
    .map(toBenchmarkDto);
}

export function findDatasourceBenchmark(
  db: Db,
  datasourceId: string,
  id: string,
): DatasourceBenchmarkDto | undefined {
  const row = db
    .select()
    .from(datasourceBenchmarks)
    .where(and(eq(datasourceBenchmarks.datasourceId, datasourceId), eq(datasourceBenchmarks.id, id)))
    .get();
  return row ? toBenchmarkDto(row) : undefined;
}

export interface InsertBenchmarkInput {
  datasourceId: string;
  question: string;
  referenceSql: string;
  explanation?: string | null;
  category?: BenchmarkCategory;
  ordered?: boolean;
  status?: BenchmarkStatus;
  source?: BenchmarkSource;
  sourceRunId?: string | null;
  sourceExampleId?: string | null;
  tables: string[];
  lastPreview?: BenchmarkPreviewSnapshot | null;
  verifiedBy?: string | null;
  verifiedAt?: number | null;
  createdBy?: string | null;
}

export function insertDatasourceBenchmark(
  db: Db,
  input: InsertBenchmarkInput,
): DatasourceBenchmarkDto {
  const now = Date.now();
  const status = input.status ?? "draft";
  const row = db
    .insert(datasourceBenchmarks)
    .values({
      id: randomUUID(),
      datasourceId: input.datasourceId,
      question: input.question.trim(),
      referenceSql: input.referenceSql.trim(),
      explanation: input.explanation?.trim() || null,
      category: input.category ?? "other",
      ordered: input.ordered ? 1 : 0,
      status,
      source: input.source ?? "manual",
      sourceRunId: input.sourceRunId ?? null,
      sourceExampleId: input.sourceExampleId ?? null,
      tablesJson: JSON.stringify([...new Set(input.tables.map((t) => t.trim().toLowerCase()).filter(Boolean))]),
      lastPreviewJson: input.lastPreview ? JSON.stringify(input.lastPreview) : null,
      verifiedBy: input.verifiedBy ?? null,
      verifiedAt: input.verifiedAt ?? (status === "verified" ? now : null),
      createdBy: input.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  return toBenchmarkDto(row);
}

export interface UpdateBenchmarkInput {
  question?: string;
  referenceSql?: string;
  explanation?: string | null;
  category?: BenchmarkCategory;
  ordered?: boolean;
  status?: BenchmarkStatus;
  tables?: string[];
  lastPreview?: BenchmarkPreviewSnapshot | null;
  lastEvalStatus?: EvalResultStatus | null;
  lastEvalAt?: number | null;
  verifiedBy?: string | null;
  verifiedAt?: number | null;
}

export function updateDatasourceBenchmark(
  db: Db,
  datasourceId: string,
  id: string,
  patch: UpdateBenchmarkInput,
): DatasourceBenchmarkDto | undefined {
  const updates: Partial<typeof datasourceBenchmarks.$inferInsert> = {
    updatedAt: Date.now(),
  };
  if (patch.question !== undefined) updates.question = patch.question.trim();
  if (patch.referenceSql !== undefined) updates.referenceSql = patch.referenceSql.trim();
  if (patch.explanation !== undefined) updates.explanation = patch.explanation?.trim() || null;
  if (patch.category !== undefined) updates.category = patch.category;
  if (patch.ordered !== undefined) updates.ordered = patch.ordered ? 1 : 0;
  if (patch.status !== undefined) updates.status = patch.status;
  if (patch.tables !== undefined) {
    updates.tablesJson = JSON.stringify(
      [...new Set(patch.tables.map((t) => t.trim().toLowerCase()).filter(Boolean))],
    );
  }
  if (patch.lastPreview !== undefined) {
    updates.lastPreviewJson = patch.lastPreview ? JSON.stringify(patch.lastPreview) : null;
  }
  if (patch.lastEvalStatus !== undefined) updates.lastEvalStatus = patch.lastEvalStatus;
  if (patch.lastEvalAt !== undefined) updates.lastEvalAt = patch.lastEvalAt;
  if (patch.verifiedBy !== undefined) updates.verifiedBy = patch.verifiedBy;
  if (patch.verifiedAt !== undefined) updates.verifiedAt = patch.verifiedAt;

  const row = db
    .update(datasourceBenchmarks)
    .set(updates)
    .where(and(eq(datasourceBenchmarks.datasourceId, datasourceId), eq(datasourceBenchmarks.id, id)))
    .returning()
    .get();
  return row ? toBenchmarkDto(row) : undefined;
}

export function deleteDatasourceBenchmark(
  db: Db,
  datasourceId: string,
  id: string,
): boolean {
  const deleted = db
    .delete(datasourceBenchmarks)
    .where(and(eq(datasourceBenchmarks.datasourceId, datasourceId), eq(datasourceBenchmarks.id, id)))
    .returning({ id: datasourceBenchmarks.id })
    .get();
  return Boolean(deleted);
}

export function getBenchmarkCounts(db: Db, datasourceId: string): BenchmarkCounts {
  const rows = db
    .select({
      status: datasourceBenchmarks.status,
      count: sql<number>`count(*)`,
    })
    .from(datasourceBenchmarks)
    .where(eq(datasourceBenchmarks.datasourceId, datasourceId))
    .groupBy(datasourceBenchmarks.status)
    .all();

  const counts: BenchmarkCounts = { total: 0, draft: 0, verified: 0, drifted: 0, archived: 0 };
  for (const row of rows) {
    const n = Number(row.count);
    counts[row.status] = n;
    if (row.status !== "archived") counts.total += n;
  }
  return counts;
}

export function createEvalRun(
  db: Db,
  input: {
    datasourceId: string;
    trigger?: EvalRunTrigger;
    modelId?: string | null;
    semanticRevisionHash?: string | null;
    totalCases: number;
    verifiedCases: number;
    createdBy?: string | null;
  },
): DatasourceEvalRunDto {
  const now = Date.now();
  const row = db
    .insert(datasourceEvalRuns)
    .values({
      id: randomUUID(),
      datasourceId: input.datasourceId,
      trigger: input.trigger ?? "manual",
      status: "running",
      modelId: input.modelId ?? null,
      semanticRevisionHash: input.semanticRevisionHash ?? null,
      totalCases: input.totalCases,
      verifiedCases: input.verifiedCases,
      createdBy: input.createdBy ?? null,
      startedAt: now,
    })
    .returning()
    .get();
  return toEvalRunDto(row);
}

export function updateEvalRun(
  db: Db,
  id: string,
  patch: Partial<{
    status: EvalRunStatus;
    modelId: string | null;
    passedCases: number;
    failedCases: number;
    driftedCases: number;
    passRate: number | null;
    improvedCount: number;
    regressedCount: number;
    durationMs: number | null;
    error: string | null;
    finishedAt: number | null;
  }>,
): DatasourceEvalRunDto | undefined {
  const updates: Partial<typeof datasourceEvalRuns.$inferInsert> = {};
  if (patch.status !== undefined) updates.status = patch.status;
  if (patch.modelId !== undefined) updates.modelId = patch.modelId;
  if (patch.passedCases !== undefined) updates.passedCases = patch.passedCases;
  if (patch.failedCases !== undefined) updates.failedCases = patch.failedCases;
  if (patch.driftedCases !== undefined) updates.driftedCases = patch.driftedCases;
  if (patch.passRate !== undefined) {
    updates.passRate =
      patch.passRate === null ? null : Math.round(Math.max(0, Math.min(1, patch.passRate)) * 10_000);
  }
  if (patch.improvedCount !== undefined) updates.improvedCount = patch.improvedCount;
  if (patch.regressedCount !== undefined) updates.regressedCount = patch.regressedCount;
  if (patch.durationMs !== undefined) updates.durationMs = patch.durationMs;
  if (patch.error !== undefined) updates.error = patch.error;
  if (patch.finishedAt !== undefined) updates.finishedAt = patch.finishedAt;

  const row = db
    .update(datasourceEvalRuns)
    .set(updates)
    .where(eq(datasourceEvalRuns.id, id))
    .returning()
    .get();
  return row ? toEvalRunDto(row) : undefined;
}

export function findEvalRun(
  db: Db,
  datasourceId: string,
  evalRunId: string,
): DatasourceEvalRunDto | undefined {
  const row = db
    .select()
    .from(datasourceEvalRuns)
    .where(
      and(
        eq(datasourceEvalRuns.datasourceId, datasourceId),
        eq(datasourceEvalRuns.id, evalRunId),
      ),
    )
    .get();
  return row ? toEvalRunDto(row) : undefined;
}

export function findRunningEvalRun(
  db: Db,
  datasourceId: string,
): DatasourceEvalRunDto | undefined {
  const row = db
    .select()
    .from(datasourceEvalRuns)
    .where(
      and(
        eq(datasourceEvalRuns.datasourceId, datasourceId),
        eq(datasourceEvalRuns.status, "running"),
      ),
    )
    .orderBy(desc(datasourceEvalRuns.startedAt), desc(datasourceEvalRuns.id))
    .get();
  return row ? toEvalRunDto(row) : undefined;
}

export function listEvalRuns(
  db: Db,
  datasourceId: string,
  limit = 20,
): DatasourceEvalRunDto[] {
  return db
    .select()
    .from(datasourceEvalRuns)
    .where(eq(datasourceEvalRuns.datasourceId, datasourceId))
    .orderBy(desc(datasourceEvalRuns.startedAt), desc(datasourceEvalRuns.id))
    .limit(limit)
    .all()
    .map(toEvalRunDto);
}

export function findLatestCompletedEvalRuns(
  db: Db,
  datasourceId: string,
  limit = 2,
): DatasourceEvalRunDto[] {
  return db
    .select()
    .from(datasourceEvalRuns)
    .where(
      and(
        eq(datasourceEvalRuns.datasourceId, datasourceId),
        eq(datasourceEvalRuns.status, "completed"),
      ),
    )
    .orderBy(desc(datasourceEvalRuns.startedAt), desc(datasourceEvalRuns.id))
    .limit(limit)
    .all()
    .map(toEvalRunDto);
}

export function insertEvalResult(
  db: Db,
  input: {
    evalRunId: string;
    benchmarkId: string;
    question: string;
    referenceSql: string;
    generatedSql?: string | null;
    status: EvalResultStatus;
    failureReason?: string | null;
    errorMessage?: string | null;
    diff?: EvalDiffSnapshot | null;
    prevStatus?: EvalResultStatus | null;
    durationMs: number;
  },
): DatasourceEvalResultDto {
  const row = db
    .insert(datasourceEvalResults)
    .values({
      id: randomUUID(),
      evalRunId: input.evalRunId,
      benchmarkId: input.benchmarkId,
      question: input.question,
      referenceSql: input.referenceSql,
      generatedSql: input.generatedSql ?? null,
      status: input.status,
      failureReason: input.failureReason ?? null,
      errorMessage: input.errorMessage ?? null,
      diffJson: input.diff ? JSON.stringify(input.diff) : null,
      prevStatus: input.prevStatus ?? null,
      durationMs: input.durationMs,
      createdAt: Date.now(),
    })
    .returning()
    .get();
  return toEvalResultDto(row);
}

export function listEvalResults(db: Db, evalRunId: string): DatasourceEvalResultDto[] {
  return db
    .select()
    .from(datasourceEvalResults)
    .where(eq(datasourceEvalResults.evalRunId, evalRunId))
    .orderBy(datasourceEvalResults.createdAt, datasourceEvalResults.id)
    .all()
    .map(toEvalResultDto);
}

export function getPreviousBenchmarkStatuses(
  db: Db,
  datasourceId: string,
  excludeRunId: string,
): Map<string, EvalResultStatus> {
  const prevRun = db
    .select()
    .from(datasourceEvalRuns)
    .where(
      and(
        eq(datasourceEvalRuns.datasourceId, datasourceId),
        eq(datasourceEvalRuns.status, "completed"),
        ne(datasourceEvalRuns.id, excludeRunId),
      ),
    )
    .orderBy(desc(datasourceEvalRuns.startedAt), desc(datasourceEvalRuns.id))
    .get();

  if (!prevRun) return new Map();
  const rows = db
    .select({
      benchmarkId: datasourceEvalResults.benchmarkId,
      status: datasourceEvalResults.status,
    })
    .from(datasourceEvalResults)
    .where(eq(datasourceEvalResults.evalRunId, prevRun.id))
    .all();

  return new Map(rows.map((row) => [row.benchmarkId, row.status]));
}
