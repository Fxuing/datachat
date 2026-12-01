/** A normalized query result: column names are kept for diagnostics, not comparison. */
export interface QueryResultSet {
  columns: string[];
  rows: unknown[][];
}

export type CompareFailureReason = "column_count" | "row_count" | "value_mismatch";

export type CompareResult =
  | { equal: true }
  | {
      equal: false;
      reason: CompareFailureReason;
      detail: string;
      expectedSample?: unknown[][];
      actualSample?: unknown[][];
    };

const NUMERIC_STRING = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
const SAMPLE_SIZE = 3;
const MAX_COLUMN_SEARCH_ATTEMPTS = 256;

function columnSignature(rows: unknown[][], colIndex: number, ordered: boolean): string {
  const values = rows.map((row) => JSON.stringify(row[colIndex] ?? null));
  if (!ordered) values.sort();
  return JSON.stringify(values);
}

function rowsMatch(
  expectedRows: unknown[][],
  actualRows: unknown[][],
  ordered: boolean,
): { equal: true } | { equal: false; detail: string; expectedSample: unknown[][]; actualSample: unknown[][] } {
  const expectedPrepared = ordered
    ? expectedRows
    : [...expectedRows].sort((left, right) => rowKey(left).localeCompare(rowKey(right)));
  const actualPrepared = ordered
    ? actualRows
    : [...actualRows].sort((left, right) => rowKey(left).localeCompare(rowKey(right)));

  for (let index = 0; index < expectedPrepared.length; index += 1) {
    if (rowKey(expectedPrepared[index]!) !== rowKey(actualPrepared[index]!)) {
      return {
        equal: false,
        detail: ordered ? `first mismatch at row ${index + 1}` : "sorted rows differ",
        expectedSample: sample(expectedPrepared),
        actualSample: sample(actualPrepared),
      };
    }
  }
  return { equal: true };
}

function findMatchingColumnProjection(
  expectedRows: unknown[][],
  actualRows: unknown[][],
  expectedColCount: number,
  actualColCount: number,
  ordered: boolean,
): boolean {
  const actualSigs = Array.from({ length: actualColCount }, (_, idx) =>
    columnSignature(actualRows, idx, ordered),
  );
  const candidates = Array.from({ length: expectedColCount }, (_, eIdx) => {
    const sig = columnSignature(expectedRows, eIdx, ordered);
    const matches: number[] = [];
    for (let aIdx = 0; aIdx < actualColCount; aIdx += 1) {
      if (actualSigs[aIdx] === sig) matches.push(aIdx);
    }
    return matches;
  });

  if (candidates.some((list) => list.length === 0)) return false;

  const visitOrder = Array.from({ length: expectedColCount }, (_, i) => i).sort(
    (a, b) => candidates[a]!.length - candidates[b]!.length,
  );
  const perm = new Array<number>(expectedColCount);
  const used = new Set<number>();
  let attempts = 0;

  const search = (depth: number): boolean => {
    if (depth === expectedColCount) {
      attempts += 1;
      const projected = actualRows.map((row) => perm.map((aIdx) => row[aIdx]));
      return rowsMatch(expectedRows, projected, ordered).equal;
    }
    const eIdx = visitOrder[depth]!;
    for (const aIdx of candidates[eIdx]!) {
      if (used.has(aIdx)) continue;
      if (attempts >= MAX_COLUMN_SEARCH_ATTEMPTS) return false;
      used.add(aIdx);
      perm[eIdx] = aIdx;
      if (search(depth + 1)) return true;
      used.delete(aIdx);
    }
    return false;
  };

  return search(0);
}

function round(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Converts driver-specific cells (Date, bigint, Buffer, DECIMAL strings) to JSON-safe values. */
export function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Number.isFinite(value) ? round(value) : String(value);
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return value.toString("base64");
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "" && NUMERIC_STRING.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return round(parsed);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, normalizeValue(record[key])]),
    );
  }
  return value;
}

export function normalizeRow(row: unknown[]): unknown[] {
  return row.map(normalizeValue);
}

function rowKey(row: unknown[]): string {
  return JSON.stringify(row);
}

function sample(rows: unknown[][]): unknown[][] {
  return rows.slice(0, SAMPLE_SIZE);
}

/**
 * Compares two result sets by shape and values. Column names and SQL text are ignored;
 * unordered comparisons sort rows so dialect-specific ordering does not matter.
 * When `allowExtraColumns` is true, an actual result with extra auxiliary columns or
 * reordered columns passes if a subset of its columns matches the expected result set.
 */
export function compareResultSets(
  expected: QueryResultSet,
  actual: QueryResultSet,
  options: { ordered?: boolean; allowExtraColumns?: boolean } = {},
): CompareResult {
  const allowExtra = options.allowExtraColumns === true;
  if (
    allowExtra
      ? actual.columns.length < expected.columns.length
      : expected.columns.length !== actual.columns.length
  ) {
    return {
      equal: false,
      reason: "column_count",
      detail: `expected ${expected.columns.length} columns, got ${actual.columns.length}`,
      expectedSample: sample(expected.rows),
      actualSample: sample(actual.rows),
    };
  }

  if (expected.rows.length !== actual.rows.length) {
    return {
      equal: false,
      reason: "row_count",
      detail: `expected ${expected.rows.length} rows, got ${actual.rows.length}`,
      expectedSample: sample(expected.rows),
      actualSample: sample(actual.rows),
    };
  }

  const ordered = options.ordered === true;
  const expectedRows = expected.rows.map(normalizeRow);
  const actualRows = actual.rows.map(normalizeRow);

  if (expected.columns.length === actual.columns.length) {
    const direct = rowsMatch(expectedRows, actualRows, ordered);
    if (direct.equal) return { equal: true };
    if (!allowExtra) {
      return {
        equal: false,
        reason: "value_mismatch",
        detail: direct.detail,
        expectedSample: direct.expectedSample,
        actualSample: direct.actualSample,
      };
    }
  }

  if (
    allowExtra &&
    findMatchingColumnProjection(
      expectedRows,
      actualRows,
      expected.columns.length,
      actual.columns.length,
      ordered,
    )
  ) {
    return { equal: true };
  }

  return {
    equal: false,
    reason: "value_mismatch",
    detail:
      actual.columns.length > expected.columns.length
        ? `no matching ${expected.columns.length}-column subset found in ${actual.columns.length} columns`
        : ordered
          ? "ordered rows differ"
          : "sorted rows differ",
    expectedSample: sample(expectedRows),
    actualSample: sample(actualRows),
  };
}
