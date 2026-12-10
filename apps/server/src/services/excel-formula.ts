import type ExcelJS from "exceljs";
import FormulaParser, {
  type FormulaErrorInstance,
  type WrappedFunctionArg,
} from "fast-formula-parser";
import { XMLParser } from "fast-xml-parser";
import JSZip from "jszip";
import { loadXlsxWorkbook } from "./file-import.js";

const { FormulaError, FormulaHelpers, Types } = FormulaParser;

export type FormulaScalarValue = string | number | boolean | Date | null;

export interface EvaluatedFormulaCell {
  value: FormulaScalarValue;
  isError: boolean;
}

export interface WorkbookFormulaEvalResult {
  /** Keyed by `${sheetName}!${row},${col}` */
  cells: Map<string, EvaluatedFormulaCell>;
  /** Keyed by sheetName -> Map<A1Address (e.g. "D10"), FormulaScalarValue> (non-error values) */
  bySheetAddress: Map<string, Map<string, FormulaScalarValue>>;
  evaluatedCount: number;
  errorCount: number;
  failedCount: number;
}

const MAX_EVAL_CELLS = 20_000;
const MAX_EVAL_MS = 3_000;
const MAX_RANGE_CELLS = 250_000;
const EXCEL_EPOCH_UTC_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

function cellCacheKey(sheetName: string, row: number, col: number): string {
  return `${sheetName}!${row},${col}`;
}

function normalizeSheetName(raw: string | undefined): string {
  if (!raw) return "";
  let name = raw.trim();
  if (name.startsWith("'") && name.endsWith("'") && name.length >= 2) {
    name = name.slice(1, -1).replace(/''/g, "'");
  }
  return name;
}

function dateToExcelSerial(date: Date): number {
  return (date.getTime() - EXCEL_EPOCH_UTC_MS) / MS_PER_DAY;
}

function extractRichTextString(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return String(value ?? "");
  const record = value as { richText?: Array<{ text?: string }> };
  if (Array.isArray(record.richText)) {
    return record.richText.map((part) => part.text ?? "").join("");
  }
  return String(value);
}

function toFormulaParserScalar(raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : FormulaError.NUM;
  if (typeof raw === "boolean" || typeof raw === "string") return raw;
  if (raw instanceof Date) return dateToExcelSerial(raw);
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return (obj.richText as Array<{ text?: string }>).map((part) => part.text ?? "").join("");
    }
    if ("error" in obj) {
      const code = typeof obj.error === "string" ? obj.error : "#VALUE!";
      return new FormulaError(code);
    }
    if ("text" in obj || "hyperlink" in obj) {
      const text = obj.text !== undefined ? extractRichTextString(obj.text) : "";
      if (text) return text;
      return typeof obj.hyperlink === "string" ? obj.hyperlink : null;
    }
  }
  return String(raw);
}

function isUnsupportedFunctionError(err: FormulaErrorInstance): boolean {
  return err.error === "#NAME?" && typeof err.message === "string" && err.message.includes("not implemented");
}

function toMatrix(arg: WrappedFunctionArg): unknown[][] {
  const accepted = FormulaHelpers.accept(arg, Types.ARRAY, undefined, false);
  if (Array.isArray(accepted)) {
    return accepted.map((row) => (Array.isArray(row) ? row : [row]));
  }
  return [[accepted]];
}

function flattenNumbers(args: WrappedFunctionArg[]): number[] {
  const out: number[] = [];
  FormulaHelpers.flattenParams(args, Types.NUMBER, true, (item) => {
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push(item);
    }
  });
  return out;
}

function wildcardToRegex(pattern: string): RegExp {
  let regexStr = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "~" && i + 1 < pattern.length) {
      const next = pattern[i + 1]!;
      regexStr += next.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
      continue;
    }
    if (ch === "*") {
      regexStr += ".*";
      continue;
    }
    if (ch === "?") {
      regexStr += ".";
      continue;
    }
    regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  regexStr += "$";
  return new RegExp(regexStr, "i");
}

function coerceCriteriaScalar(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();
  if (upper === "TRUE") return true;
  if (upper === "FALSE") return false;
  if (trimmed !== "" && !Number.isNaN(Number(trimmed))) {
    return Number(trimmed);
  }
  return raw;
}

function matchesExcelCriteria(cellValue: unknown, criteriaRaw: unknown): boolean {
  if (criteriaRaw instanceof FormulaError) {
    return cellValue instanceof FormulaError && cellValue.equals(criteriaRaw);
  }
  if (cellValue instanceof FormulaError) return false;

  if (typeof criteriaRaw === "number") {
    return typeof cellValue === "number" && cellValue === criteriaRaw;
  }
  if (typeof criteriaRaw === "boolean") {
    return typeof cellValue === "boolean" && cellValue === criteriaRaw;
  }

  const criteriaStr = criteriaRaw === null || criteriaRaw === undefined ? "" : String(criteriaRaw);
  const opMatch = criteriaStr.match(/^(<>|>=|<=|>|<|=)(.*)$/);
  if (opMatch) {
    const op = opMatch[1]!;
    const rhsRaw = opMatch[2]!;
    const rhs = coerceCriteriaScalar(rhsRaw);

    if (op === "=" && rhsRaw === "") {
      return cellValue === null || cellValue === undefined || cellValue === "";
    }
    if (op === "<>" && rhsRaw === "") {
      return cellValue !== null && cellValue !== undefined && cellValue !== "";
    }
    if (typeof rhs === "string" && (op === "=" || op === "<>") && /[*?]/.test(rhs)) {
      const matched =
        cellValue !== null &&
        cellValue !== undefined &&
        wildcardToRegex(rhs).test(String(cellValue));
      return op === "=" ? matched : !matched;
    }
    if (typeof rhs === "number") {
      if (typeof cellValue !== "number") return op === "<>";
      switch (op) {
        case "=":
          return cellValue === rhs;
        case "<>":
          return cellValue !== rhs;
        case ">":
          return cellValue > rhs;
        case ">=":
          return cellValue >= rhs;
        case "<":
          return cellValue < rhs;
        case "<=":
          return cellValue <= rhs;
      }
    }
    const lhsText = cellValue === null || cellValue === undefined ? "" : String(cellValue);
    const rhsText = String(rhs);
    const cmp = lhsText.localeCompare(rhsText, undefined, { sensitivity: "accent" });
    switch (op) {
      case "=":
        return lhsText.toLowerCase() === rhsText.toLowerCase();
      case "<>":
        return lhsText.toLowerCase() !== rhsText.toLowerCase();
      case ">":
        return cmp > 0;
      case ">=":
        return cmp >= 0;
      case "<":
        return cmp < 0;
      case "<=":
        return cmp <= 0;
    }
  }

  if (criteriaStr === "") {
    return cellValue === null || cellValue === undefined || cellValue === "";
  }

  if (/[*?]/.test(criteriaStr)) {
    return (
      cellValue !== null &&
      cellValue !== undefined &&
      wildcardToRegex(criteriaStr).test(String(cellValue))
    );
  }

  if (typeof cellValue === "string") {
    return cellValue.toLowerCase() === criteriaStr.toLowerCase();
  }
  if (typeof cellValue === "number") {
    const asNum = Number(criteriaStr);
    return criteriaStr.trim() !== "" && Number.isFinite(asNum) && cellValue === asNum;
  }
  if (typeof cellValue === "boolean") {
    const upper = criteriaStr.trim().toUpperCase();
    return (upper === "TRUE" && cellValue) || (upper === "FALSE" && !cellValue);
  }
  return false;
}

function collectMultiCriteriaValues(
  targetMatrix: unknown[][] | null,
  criteriaArgs: WrappedFunctionArg[],
): unknown[] {
  if (criteriaArgs.length < 2 || criteriaArgs.length % 2 !== 0) {
    throw FormulaError.VALUE;
  }
  const pairs: Array<{ range: unknown[][]; criteria: unknown }> = [];
  for (let i = 0; i < criteriaArgs.length; i += 2) {
    const rangeMatrix = toMatrix(criteriaArgs[i]!);
    const criteriaVal = FormulaHelpers.accept(criteriaArgs[i + 1]!);
    pairs.push({ range: rangeMatrix, criteria: criteriaVal });
  }

  const base = targetMatrix ?? pairs[0]!.range;
  const rows = base.length;
  const cols = base[0]?.length ?? 0;
  for (const pair of pairs) {
    if (pair.range.length !== rows || (pair.range[0]?.length ?? 0) !== cols) {
      throw FormulaError.VALUE;
    }
  }

  const matched: unknown[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      let ok = true;
      for (const pair of pairs) {
        if (!matchesExcelCriteria(pair.range[r]?.[c], pair.criteria)) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matched.push(targetMatrix ? targetMatrix[r]?.[c] : 1);
      }
    }
  }
  return matched;
}

function computeRank(
  valArg: WrappedFunctionArg,
  refArg: WrappedFunctionArg,
  orderArg: WrappedFunctionArg | undefined,
  averageTies: boolean,
): number | FormulaErrorInstance {
  const target = FormulaHelpers.accept(valArg, Types.NUMBER) as number;
  if (typeof target !== "number" || !Number.isFinite(target)) return FormulaError.VALUE;

  const matrix = toMatrix(refArg);
  const nums: number[] = [];
  for (const row of matrix) {
    for (const cell of row) {
      if (typeof cell === "number" && Number.isFinite(cell)) {
        nums.push(cell);
      }
    }
  }

  const orderRaw =
    orderArg && !orderArg.omitted ? FormulaHelpers.accept(orderArg, Types.NUMBER) : 0;
  const ascending = typeof orderRaw === "number" && orderRaw !== 0;

  let strictlyBetter = 0;
  let equalCount = 0;
  for (const n of nums) {
    if (n === target) {
      equalCount += 1;
    } else if (ascending ? n < target : n > target) {
      strictlyBetter += 1;
    }
  }
  if (equalCount === 0) return FormulaError.NA;
  if (averageTies) {
    return 1 + strictlyBetter + (equalCount - 1) / 2;
  }
  return 1 + strictlyBetter;
}

function cellsEqualForLookup(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "string" && typeof b === "string") {
    return a.toLowerCase() === b.toLowerCase();
  }
  if (typeof a === "number" && typeof b === "number") {
    return a === b;
  }
  return false;
}

function buildCustomFunctions(): Record<string, (...args: WrappedFunctionArg[]) => unknown> {
  return {
    RANK: (valArg, refArg, orderArg) => computeRank(valArg, refArg, orderArg, false),
    "RANK.EQ": (valArg, refArg, orderArg) => computeRank(valArg, refArg, orderArg, false),
    "RANK.AVG": (valArg, refArg, orderArg) => computeRank(valArg, refArg, orderArg, true),

    MIN: (...args) => {
      const nums = flattenNumbers(args);
      if (nums.length === 0) return 0;
      let min = nums[0]!;
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i]! < min) min = nums[i]!;
      }
      return min;
    },

    MAX: (...args) => {
      const nums = flattenNumbers(args);
      if (nums.length === 0) return 0;
      let max = nums[0]!;
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i]! > max) max = nums[i]!;
      }
      return max;
    },

    MINA: (...args) => {
      const nums: number[] = [];
      FormulaHelpers.flattenParams(args, null, true, (item) => {
        if (typeof item === "number" && Number.isFinite(item)) nums.push(item);
        else if (typeof item === "boolean") nums.push(item ? 1 : 0);
        else if (typeof item === "string") nums.push(0);
      });
      return nums.length === 0 ? 0 : Math.min(...nums);
    },

    MAXA: (...args) => {
      const nums: number[] = [];
      FormulaHelpers.flattenParams(args, null, true, (item) => {
        if (typeof item === "number" && Number.isFinite(item)) nums.push(item);
        else if (typeof item === "boolean") nums.push(item ? 1 : 0);
        else if (typeof item === "string") nums.push(0);
      });
      return nums.length === 0 ? 0 : Math.max(...nums);
    },

    COUNTA: (...args) => {
      let count = 0;
      FormulaHelpers.flattenParams(args, null, true, (item, info) => {
        if (info.isLiteral) {
          if (item !== null && item !== undefined) count += 1;
          return;
        }
        if (item !== null && item !== undefined && item !== "") {
          count += 1;
        }
      });
      return count;
    },

    SUMIFS: (sumRangeArg, ...criteriaArgs) => {
      const sumMatrix = toMatrix(sumRangeArg);
      const matched = collectMultiCriteriaValues(sumMatrix, criteriaArgs);
      let total = 0;
      for (const val of matched) {
        if (typeof val === "number" && Number.isFinite(val)) total += val;
      }
      return total;
    },

    COUNTIFS: (...criteriaArgs) => {
      return collectMultiCriteriaValues(null, criteriaArgs).length;
    },

    AVERAGEIFS: (avgRangeArg, ...criteriaArgs) => {
      const avgMatrix = toMatrix(avgRangeArg);
      const matched = collectMultiCriteriaValues(avgMatrix, criteriaArgs);
      let total = 0;
      let count = 0;
      for (const val of matched) {
        if (typeof val === "number" && Number.isFinite(val)) {
          total += val;
          count += 1;
        }
      }
      if (count === 0) return FormulaError.DIV0;
      return total / count;
    },

    MAXIFS: (maxRangeArg, ...criteriaArgs) => {
      const maxMatrix = toMatrix(maxRangeArg);
      const matched = collectMultiCriteriaValues(maxMatrix, criteriaArgs).filter(
        (v): v is number => typeof v === "number" && Number.isFinite(v),
      );
      if (matched.length === 0) return 0;
      return Math.max(...matched);
    },

    MINIFS: (minRangeArg, ...criteriaArgs) => {
      const minMatrix = toMatrix(minRangeArg);
      const matched = collectMultiCriteriaValues(minMatrix, criteriaArgs).filter(
        (v): v is number => typeof v === "number" && Number.isFinite(v),
      );
      if (matched.length === 0) return 0;
      return Math.min(...matched);
    },

    MATCH: (lookupArg, lookupArrayArg, matchTypeArg) => {
      const lookupVal = FormulaHelpers.accept(lookupArg);
      const matrix = toMatrix(lookupArrayArg);
      const rows = matrix.length;
      const cols = matrix[0]?.length ?? 0;
      if (rows > 1 && cols > 1) return FormulaError.NA;
      const vec: unknown[] =
        rows === 1 ? (matrix[0] ?? []) : matrix.map((r) => r[0]);
      const matchTypeRaw =
        matchTypeArg && !matchTypeArg.omitted
          ? FormulaHelpers.accept(matchTypeArg, Types.NUMBER)
          : 1;
      const matchType = typeof matchTypeRaw === "number" ? matchTypeRaw : 1;

      if (matchType === 0) {
        const isWildcard = typeof lookupVal === "string" && /[*?]/.test(lookupVal);
        const re = isWildcard ? wildcardToRegex(lookupVal) : null;
        for (let i = 0; i < vec.length; i += 1) {
          const cand = vec[i];
          if (re) {
            if (typeof cand === "string" && re.test(cand)) return i + 1;
          } else if (cellsEqualForLookup(cand, lookupVal)) {
            return i + 1;
          }
        }
        return FormulaError.NA;
      }

      if (matchType > 0) {
        let bestIdx = -1;
        for (let i = 0; i < vec.length; i += 1) {
          const cand = vec[i];
          if (typeof cand === "number" && typeof lookupVal === "number") {
            if (cand <= lookupVal) bestIdx = i;
            else break;
          } else if (typeof cand === "string" && typeof lookupVal === "string") {
            if (cand.toLowerCase().localeCompare(lookupVal.toLowerCase()) <= 0) bestIdx = i;
            else break;
          }
        }
        return bestIdx >= 0 ? bestIdx + 1 : FormulaError.NA;
      }

      let bestIdx = -1;
      for (let i = 0; i < vec.length; i += 1) {
        const cand = vec[i];
        if (typeof cand === "number" && typeof lookupVal === "number") {
          if (cand >= lookupVal) bestIdx = i;
          else break;
        } else if (typeof cand === "string" && typeof lookupVal === "string") {
          if (cand.toLowerCase().localeCompare(lookupVal.toLowerCase()) >= 0) bestIdx = i;
          else break;
        }
      }
      return bestIdx >= 0 ? bestIdx + 1 : FormulaError.NA;
    },

    XLOOKUP: (lookupArg, lookupArrayArg, returnArrayArg, ifNotFoundArg, matchModeArg) => {
      const lookupVal = FormulaHelpers.accept(lookupArg);
      const lookupMatrix = toMatrix(lookupArrayArg);
      const returnMatrix = toMatrix(returnArrayArg);
      const lookupRows = lookupMatrix.length;
      const lookupCols = lookupMatrix[0]?.length ?? 0;
      const lookupVec: unknown[] =
        lookupRows === 1 ? (lookupMatrix[0] ?? []) : lookupMatrix.map((r) => r[0]);
      const returnIsRow = returnMatrix.length === 1 && lookupRows === 1;
      const matchMode =
        matchModeArg && !matchModeArg.omitted
          ? Number(FormulaHelpers.accept(matchModeArg, Types.NUMBER))
          : 0;

      const isWildcard = matchMode === 2 && typeof lookupVal === "string" && /[*?]/.test(lookupVal);
      const re = isWildcard ? wildcardToRegex(lookupVal) : null;

      let foundIdx = -1;
      for (let i = 0; i < lookupVec.length; i += 1) {
        const cand = lookupVec[i];
        if (re) {
          if (typeof cand === "string" && re.test(cand)) {
            foundIdx = i;
            break;
          }
        } else if (cellsEqualForLookup(cand, lookupVal)) {
          foundIdx = i;
          break;
        }
      }
      if (foundIdx === -1) {
        if (ifNotFoundArg && !ifNotFoundArg.omitted) {
          return FormulaHelpers.accept(ifNotFoundArg);
        }
        return FormulaError.NA;
      }
      if (lookupRows > 1 && lookupCols > 1) return FormulaError.VALUE;
      const value = returnIsRow
        ? returnMatrix[0]?.[foundIdx]
        : returnMatrix[foundIdx]?.[0];
      return value === undefined ? FormulaError.REF : value;
    },

    SUBTOTAL: (funcNumArg, ...refArgs) => {
      const rawNum = FormulaHelpers.accept(funcNumArg, Types.NUMBER) as number;
      if (typeof rawNum !== "number" || !Number.isFinite(rawNum)) return FormulaError.VALUE;
      const code = rawNum >= 100 ? rawNum - 100 : rawNum;
      const nums = flattenNumbers(refArgs);
      switch (code) {
        case 1: {
          if (nums.length === 0) return FormulaError.DIV0;
          return nums.reduce((a, b) => a + b, 0) / nums.length;
        }
        case 2:
          return nums.length;
        case 3: {
          let cnt = 0;
          FormulaHelpers.flattenParams(refArgs, null, true, (item) => {
            if (item !== null && item !== undefined && item !== "") cnt += 1;
          });
          return cnt;
        }
        case 4:
          return nums.length === 0 ? 0 : Math.max(...nums);
        case 5:
          return nums.length === 0 ? 0 : Math.min(...nums);
        case 6:
          return nums.length === 0 ? 0 : nums.reduce((a, b) => a * b, 1);
        case 9:
          return nums.reduce((a, b) => a + b, 0);
        default:
          return FormulaError.VALUE;
      }
    },
  };
}

function getCellFormulaString(cell: ExcelJS.Cell): string | null {
  const raw = cell.value;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as unknown as Record<string, unknown>;
  if (!("formula" in obj) && !("sharedFormula" in obj)) return null;
  const formulaStr = typeof cell.formula === "string" && cell.formula.trim()
    ? cell.formula.trim()
    : typeof obj.formula === "string" && obj.formula.trim()
      ? obj.formula.trim()
      : null;
  if (!formulaStr) return null;
  return formulaStr.startsWith("=") ? formulaStr.slice(1) : formulaStr;
}

function normalizeEvaluatedResult(raw: unknown): EvaluatedFormulaCell | "unsupported" {
  if (raw instanceof FormulaError) {
    if (isUnsupportedFunctionError(raw)) {
      return "unsupported";
    }
    return { value: null, isError: true };
  }
  if (raw === null || raw === undefined) {
    return { value: null, isError: false };
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      return { value: null, isError: true };
    }
    return { value: Object.is(raw, -0) ? 0 : raw, isError: false };
  }
  if (typeof raw === "boolean" || typeof raw === "string") {
    return { value: raw, isError: false };
  }
  if (raw instanceof Date) {
    return { value: raw, isError: false };
  }
  if (Array.isArray(raw)) {
    const first = raw[0];
    if (Array.isArray(first)) {
      return normalizeEvaluatedResult(first[0]);
    }
    return normalizeEvaluatedResult(first);
  }
  return { value: String(raw), isError: false };
}

function hasAnyUncachedFormula(workbook: ExcelJS.Workbook): boolean {
  for (const worksheet of workbook.worksheets) {
    for (let r = 1; r <= worksheet.rowCount; r += 1) {
      const wsRow = worksheet.getRow(r);
      for (let c = 1; c <= worksheet.columnCount; c += 1) {
        const cell = wsRow.getCell(c);
        const v = cell.value;
        if (!v || typeof v !== "object") continue;
        const obj = v as unknown as Record<string, unknown>;
        if (("formula" in obj || "sharedFormula" in obj) && (obj.result === undefined || obj.result === null)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Evaluate uncached Excel formula cells in-memory across all sheets of an ExcelJS workbook.
 * Supports cross-sheet references, merged cells, shared formulas, chained dependencies,
 * and common aggregation/lookup functions missing or stubbed in fast-formula-parser.
 */
export function evaluateWorkbookFormulas(workbook: ExcelJS.Workbook): WorkbookFormulaEvalResult {
  const cells = new Map<string, EvaluatedFormulaCell>();
  const bySheetAddress = new Map<string, Map<string, FormulaScalarValue>>();
  let evaluatedCount = 0;
  let errorCount = 0;
  let failedCount = 0;

  if (!hasAnyUncachedFormula(workbook)) {
    return { cells, bySheetAddress, evaluatedCount, errorCount, failedCount };
  }

  const sheetByLowerName = new Map<string, ExcelJS.Worksheet>();
  for (const ws of workbook.worksheets) {
    sheetByLowerName.set(ws.name.toLowerCase(), ws);
  }

  const resolveSheet = (rawSheetName: string | undefined, fallbackName: string): ExcelJS.Worksheet | undefined => {
    const normalized = normalizeSheetName(rawSheetName) || fallbackName;
    return sheetByLowerName.get(normalized.toLowerCase());
  };

  const memo = new Map<string, unknown>();
  const visiting = new Set<string>();
  const customFunctions = buildCustomFunctions();
  const parserPool: FormulaParser[] = [];
  const startTime = Date.now();
  let evalSteps = 0;

  const acquireParser = (): FormulaParser => {
    const existing = parserPool.pop();
    if (existing) return existing;
    return new FormulaParser({
      onCell: (ref) => {
        const targetSheet = resolveSheet(ref.sheet, "");
        if (!targetSheet) return FormulaError.REF;
        return evalCellAt(targetSheet, ref.row, ref.col);
      },
      onRange: (ref) => {
        const targetSheet = resolveSheet(ref.sheet, "");
        if (!targetSheet) return [[]];
        const r1 = Math.max(1, ref.from.row);
        const c1 = Math.max(1, ref.from.col);
        const r2 = Math.min(ref.to.row, targetSheet.rowCount);
        const c2 = Math.min(ref.to.col, targetSheet.columnCount);
        if (r2 < r1 || c2 < c1) return [[]];
        const total = (r2 - r1 + 1) * (c2 - c1 + 1);
        if (total > MAX_RANGE_CELLS) {
          throw new Error(`Formula range exceeds cell limit (${total})`);
        }
        const matrix: unknown[][] = [];
        for (let r = r1; r <= r2; r += 1) {
          const rowArr: unknown[] = [];
          for (let c = c1; c <= c2; c += 1) {
            rowArr.push(evalCellAt(targetSheet, r, c));
          }
          matrix.push(rowArr);
        }
        return matrix;
      },
      onVariable: (name) => {
        const definedNames = workbook.definedNames as unknown as
          | { model?: Array<{ name?: string; ranges?: string[] }> }
          | undefined;
        const entry = definedNames?.model?.find(
          (d) => typeof d.name === "string" && d.name.toLowerCase() === name.toLowerCase(),
        );
        const firstRange = entry?.ranges?.[0];
        if (!firstRange) return undefined;
        const match = firstRange.match(/^(?:'([^']+)'|([^!]+))!\$?([A-Za-z]+)\$?(\d+)$/);
        if (!match) return undefined;
        const sheetName = (match[1] ?? match[2] ?? "").replace(/''/g, "'");
        const targetSheet = resolveSheet(sheetName, "");
        if (!targetSheet) return undefined;
        const colLetters = match[3]!.toUpperCase();
        let col = 0;
        for (let i = 0; i < colLetters.length; i += 1) {
          col = col * 26 + (colLetters.charCodeAt(i) - 64);
        }
        return evalCellAt(targetSheet, Number(match[4]), col);
      },
      functions: customFunctions,
    });
  };

  const evalCellAt = (worksheet: ExcelJS.Worksheet, row: number, col: number): unknown => {
    if (row < 1 || col < 1 || row > worksheet.rowCount || col > worksheet.columnCount) {
      return null;
    }
    const rawCell = worksheet.getRow(row).getCell(col);
    const cell =
      rawCell.isMerged && rawCell.master && rawCell.address !== rawCell.master.address
        ? rawCell.master
        : rawCell;

    const cellRow = Number(cell.row);
    const cellCol = Number(cell.col);
    const key = cellCacheKey(worksheet.name, cellRow, cellCol);
    if (memo.has(key)) {
      return memo.get(key);
    }

    const v = cell.value;
    if (v && typeof v === "object") {
      const obj = v as unknown as Record<string, unknown>;
      if ("formula" in obj || "sharedFormula" in obj) {
        if (obj.result !== undefined && obj.result !== null) {
          const scalar = toFormulaParserScalar(obj.result);
          memo.set(key, scalar);
          return scalar;
        }
        const formulaBody = getCellFormulaString(cell);
        if (!formulaBody) {
          return null;
        }
        if (visiting.has(key)) {
          return FormulaError.REF;
        }
        if (evalSteps >= MAX_EVAL_CELLS || Date.now() - startTime > MAX_EVAL_MS) {
          throw new Error("Formula evaluation budget exceeded");
        }
        evalSteps += 1;
        visiting.add(key);
        const parser = acquireParser();
        try {
          const parsed = parser.parse(formulaBody, {
            sheet: worksheet.name,
            row: cellRow,
            col: cellCol,
          });
          memo.set(key, parsed);
          return parsed;
        } finally {
          parserPool.push(parser);
          visiting.delete(key);
        }
      }
    }

    const scalar = toFormulaParserScalar(v);
    memo.set(key, scalar);
    return scalar;
  };

  for (const worksheet of workbook.worksheets) {
    let sheetAddresses: Map<string, FormulaScalarValue> | undefined;

    for (let r = 1; r <= worksheet.rowCount; r += 1) {
      const wsRow = worksheet.getRow(r);
      for (let c = 1; c <= worksheet.columnCount; c += 1) {
        const rawCell = wsRow.getCell(c);
        const cell =
          rawCell.isMerged && rawCell.master && rawCell.address !== rawCell.master.address
            ? rawCell.master
            : rawCell;
        if (Number(cell.row) !== r || Number(cell.col) !== c) continue;

        const v = cell.value;
        if (!v || typeof v !== "object") continue;
        const obj = v as unknown as Record<string, unknown>;
        if (!("formula" in obj) && !("sharedFormula" in obj)) continue;
        if (obj.result !== undefined && obj.result !== null) continue;

        const key = cellCacheKey(worksheet.name, r, c);
        if (cells.has(key)) continue;

        try {
          const rawEvaluated = evalCellAt(worksheet, r, c);
          const normalized = normalizeEvaluatedResult(rawEvaluated);
          if (normalized === "unsupported") {
            failedCount += 1;
            continue;
          }
          cells.set(key, normalized);
          if (normalized.isError) {
            errorCount += 1;
          } else {
            evaluatedCount += 1;
            if (!sheetAddresses) {
              sheetAddresses = new Map<string, FormulaScalarValue>();
              bySheetAddress.set(worksheet.name, sheetAddresses);
            }
            sheetAddresses.set(cell.address, normalized.value);
          }
        } catch {
          failedCount += 1;
        }
      }
    }
  }

  return { cells, bySheetAddress, evaluatedCount, errorCount, failedCount };
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function resolveWorkbookSheetPaths(
  workbookXml: string,
  relsXml: string,
): Map<string, string> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
  });
  const wbParsed = parser.parse(workbookXml) as {
    workbook?: {
      sheets?: {
        sheet?: Array<Record<string, unknown>> | Record<string, unknown>;
      };
    };
  };
  const relsParsed = parser.parse(relsXml) as {
    Relationships?: {
      Relationship?: Array<Record<string, unknown>> | Record<string, unknown>;
    };
  };

  const relListRaw = relsParsed.Relationships?.Relationship;
  const relList = Array.isArray(relListRaw)
    ? relListRaw
    : relListRaw
      ? [relListRaw]
      : [];
  const targetByRId = new Map<string, string>();
  for (const rel of relList) {
    const id = typeof rel["@_Id"] === "string" ? rel["@_Id"] : "";
    const target = typeof rel["@_Target"] === "string" ? rel["@_Target"] : "";
    if (!id || !target) continue;
    const normalized = target.replace(/^\/+/, "");
    const zipPath = normalized.startsWith("xl/") ? normalized : `xl/${normalized}`;
    targetByRId.set(id, zipPath);
  }

  const sheetListRaw = wbParsed.workbook?.sheets?.sheet;
  const sheetList = Array.isArray(sheetListRaw)
    ? sheetListRaw
    : sheetListRaw
      ? [sheetListRaw]
      : [];
  const map = new Map<string, string>();
  for (const sheet of sheetList) {
    const name = typeof sheet["@_name"] === "string" ? sheet["@_name"] : "";
    const rId =
      typeof sheet["@_r:id"] === "string"
        ? sheet["@_r:id"]
        : typeof sheet["@_id"] === "string"
          ? sheet["@_id"]
          : "";
    const zipPath = targetByRId.get(rId);
    if (name && zipPath) {
      map.set(name, zipPath);
    }
  }
  return map;
}

function setCellTypeAttr(openTag: string, nextType: string | null): string {
  const hasType = /\bt=["'][^"']*["']/.test(openTag);
  if (nextType === null) {
    return hasType ? openTag.replace(/\s*\bt=["'][^"']*["']/, "") : openTag;
  }
  if (hasType) {
    return openTag.replace(/\bt=["'][^"']*["']/, `t="${nextType}"`);
  }
  return openTag.replace(/>$/, ` t="${nextType}">`);
}

function injectCachedValuesIntoWorksheetXml(
  xml: string,
  addressValues: Map<string, FormulaScalarValue>,
): string {
  if (addressValues.size === 0) return xml;
  return xml.replace(
    /(<c\b[^>]*\br="([A-Z]+\d+)"[^>]*>)([\s\S]*?<\/c>)/g,
    (fullMatch, openTag: string, addr: string, body: string) => {
      if (!addressValues.has(addr)) return fullMatch;
      const value = addressValues.get(addr);
      if (value === null || value === undefined) return fullMatch;
      if (!/<f(?:\s|>|\/)/i.test(body)) return fullMatch;
      // Preserve existing non-empty cached values if present.
      if (/<v>[^<]+<\/v>/i.test(body)) return fullMatch;

      let nextType: string | null = null;
      let serializedValue: string;
      if (typeof value === "number") {
        if (!Number.isFinite(value)) return fullMatch;
        nextType = null;
        serializedValue = String(value);
      } else if (typeof value === "boolean") {
        nextType = "b";
        serializedValue = value ? "1" : "0";
      } else if (value instanceof Date) {
        nextType = null;
        serializedValue = String(dateToExcelSerial(value));
      } else {
        nextType = "str";
        serializedValue = escapeXmlText(String(value));
      }

      const strippedBody = body
        .replace(/<v\s*\/>/gi, "")
        .replace(/<v><\/v>/gi, "");

      let nextBody: string;
      if (/<\/f>/i.test(strippedBody)) {
        nextBody = strippedBody.replace(/<\/f>/i, `</f><v>${serializedValue}</v>`);
      } else {
        nextBody = strippedBody.replace(/(<f\b[^>]*\/>)/i, `$1<v>${serializedValue}</v>`);
      }

      const nextOpenTag = setCellTypeAttr(openTag, nextType);
      return `${nextOpenTag}${nextBody}`;
    },
  );
}

/**
 * Evaluate uncached formulas in an .xlsx buffer and write their cached `<v>` values back into an
 * in-memory copy of the archive (keeping original formulas, styles, merges, and charts intact)
 * so tools like Python `openpyxl(..., data_only=True)` and `pandas.read_excel()` read computed numbers.
 */
export async function hydrateXlsxFormulasIfNeeded(buffer: Buffer): Promise<Buffer> {
  const { workbook } = await loadXlsxWorkbook(buffer);
  const evalResult = evaluateWorkbookFormulas(workbook);
  if (evalResult.bySheetAddress.size === 0) {
    return buffer;
  }

  const zip = await JSZip.loadAsync(buffer);
  const wbEntry = zip.file("xl/workbook.xml");
  const relsEntry = zip.file("xl/_rels/workbook.xml.rels");
  if (!wbEntry || !relsEntry) {
    return buffer;
  }

  const sheetPathByName = resolveWorkbookSheetPaths(
    await wbEntry.async("string"),
    await relsEntry.async("string"),
  );

  let modified = false;
  for (const [sheetName, addressValues] of evalResult.bySheetAddress.entries()) {
    if (addressValues.size === 0) continue;
    const sheetZipPath = sheetPathByName.get(sheetName);
    if (!sheetZipPath) continue;
    const wsEntry = zip.file(sheetZipPath);
    if (!wsEntry) continue;
    const originalXml = await wsEntry.async("string");
    const updatedXml = injectCachedValuesIntoWorksheetXml(originalXml, addressValues);
    if (updatedXml !== originalXml) {
      zip.file(sheetZipPath, updatedXml);
      modified = true;
    }
  }

  if (!modified) {
    return buffer;
  }
  return zip.generateAsync({ type: "nodebuffer" });
}
