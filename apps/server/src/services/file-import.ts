import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import type {
  FileColumnFormatHint,
  FileColumnType,
  FileTableColumn,
} from "../db/repositories/conversation-files.js";
import {
  evaluateWorkbookFormulas,
  type EvaluatedFormulaCell,
} from "./excel-formula.js";

export const FILE_MAX_SIZE_BYTES = 20 * 1024 * 1024;
export const FILE_MAX_FILES_PER_UPLOAD = 5;
export const FILE_MAX_TABLES_PER_CONVERSATION = 10;
export const FILE_MAX_ROWS_PER_CONVERSATION = 200_000;
export const FILE_MAX_COLUMNS_PER_TABLE = 200;
export const FILE_MAX_HEADER_ROW = 20;
export const FILE_SAMPLE_ROWS = 3;

const HEADER_SCAN_LIMIT = 10;
const TYPE_SAMPLE_LIMIT = 1_000;
const MAX_IDENT_LENGTH = 48;
const MAX_SAMPLE_VALUE_LENGTH = 40;
const MAX_PREVIEW_CELL_LENGTH = 120;

export type FileImportErrorCode =
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_FILE_TYPE"
  | "EMPTY_FILE"
  | "TOO_MANY_FILES"
  | "TOO_MANY_TABLES"
  | "TOO_MANY_ROWS"
  | "TOO_MANY_COLUMNS"
  | "INVALID_HEADER_ROW"
  | "PARSE_ERROR";

export class FileImportError extends Error {
  constructor(
    readonly code: FileImportErrorCode,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = "FileImportError";
  }
}

export interface UploadedFileInput {
  fileName: string;
  buffer: Buffer;
  /** Optional 1-based header row override; omit or pass 0 for auto-detection. */
  headerRow?: number;
}

export interface ParsedTable {
  tableName: string;
  displayName: string;
  sheetName: string | null;
  rowCount: number;
  columns: FileTableColumn[];
  sampleRows: Array<Array<string | number | null>>;
  warnings: string[];
  rows: Array<Array<string | number | null>>;
}

export type WorkbookComplexity = "standard" | "complex";

export interface SheetStructureProfile {
  sheetName: string;
  state: "visible" | "hidden" | "veryHidden";
  rowCount: number;
  colCount: number;
  mergedRangeCount: number;
  mergedRanges: string[];
  headerRegionMergeCount: number;
  multiRowHeaderLikely: boolean;
  horizontalDataMergeCount: number;
  multiBlockLikely: boolean;
  subtotalRows: number[];
  subtotalRowCount: number;
  formulaCount: number;
  uncachedFormulaCount: number;
  formulaErrorCount: number;
  topRows: Array<{ rowNumber: number; cells: Array<string | number | null> }>;
  complexity: WorkbookComplexity;
  complexityReasons: string[];
}

export interface WorkbookStructureProfile {
  fileName: string;
  fileType: "xlsx" | "csv";
  complexity: WorkbookComplexity;
  complexityReasons: string[];
  sheetCount: number;
  hiddenSheetCount: number;
  sheets: SheetStructureProfile[];
}

export interface ParsedFileResult {
  fileName: string;
  fileType: "xlsx" | "csv";
  sizeBytes: number;
  headerRow: number;
  detectedHeaderRow: number;
  tableCount: number;
  rowCount: number;
  tables: ParsedTable[];
  profile: WorkbookStructureProfile;
}

export interface ParseUploadedFilesOptions {
  existingTableNames?: Iterable<string>;
  existingTableCount?: number;
  existingRowCount?: number;
}

export interface ParseUploadedFilesResult {
  files: ParsedFileResult[];
  allTables: ParsedTable[];
  totalTables: number;
  totalRows: number;
}

type RawCellValue = string | number | boolean | Date | null;

interface ExcelExtractCounters {
  formulaErrors: number;
  formulaCount: number;
  evaluatedFormulas: number;
  uncachedFormulas: number;
}

interface RawSheetGrid {
  sheetName: string | null;
  state: "visible" | "hidden" | "veryHidden";
  colCount: number;
  /** 0-based rows including blank rows up to the last non-empty row. */
  rows: RawCellValue[][];
  /** Tracks distinct master addresses in early rows so horizontal merged title banners count as 1 value. */
  distinctBannerCounts: number[];
  mergedRanges: string[];
  hasMergedDataCells: boolean;
  formulaCount: number;
  evaluatedFormulaCount: number;
  uncachedFormulaCount: number;
  formulaErrorCount: number;
}

const GENERIC_SHEET_NAMES = new Set(["sheet", "sheet1", "工作表", "工作表1"]);

function safeBaseName(fileName: string): string {
  const normalized = path.basename(fileName.trim() || "uploaded_file");
  return normalized || "uploaded_file";
}

function fileExtension(fileName: string): string {
  return path.extname(fileName.trim()).toLowerCase();
}

function detectFileType(fileName: string): "xlsx" | "csv" {
  const ext = fileExtension(fileName);
  if (ext === ".xlsx") return "xlsx";
  if (ext === ".csv") return "csv";
  if (ext === ".xls") {
    throw new FileImportError(
      "UNSUPPORTED_FILE_TYPE",
      "暂不支持旧版 .xls 格式，请先在 Excel 中另存为 .xlsx 或 .csv 后上传",
      400,
    );
  }
  throw new FileImportError(
    "UNSUPPORTED_FILE_TYPE",
    `文件「${safeBaseName(fileName)}」格式不支持，仅支持 .xlsx 和 .csv 文件`,
    400,
  );
}

/** Decode CSV buffer: strip UTF-8 BOM, try strict UTF-8, then fallback to GB18030. */
export function decodeCsvBuffer(buffer: Buffer): string {
  let slice = buffer;
  if (
    slice.length >= 3 &&
    slice[0] === 0xef &&
    slice[1] === 0xbb &&
    slice[2] === 0xbf
  ) {
    slice = slice.subarray(3);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(slice);
  } catch {
    return new TextDecoder("gb18030", { fatal: false }).decode(slice);
  }
}

function sniffCsvDelimiter(text: string): string {
  const lines = text.split(/\r\n|\n|\r/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0) ?? "";
  if (!firstNonEmpty) return ",";
  if (firstNonEmpty.includes(",")) return ",";
  if (firstNonEmpty.includes("\t")) return "\t";
  if (firstNonEmpty.includes(";")) return ";";
  return ",";
}

/** RFC 4180 compliant CSV parser handling quoted newlines and escaped quotes. */
export function parseCsvText(text: string): RawCellValue[][] {
  const delimiter = sniffCsvDelimiter(text);
  const rows: RawCellValue[][] = [];
  let row: RawCellValue[] = [];
  let field = "";
  let inQuotes = false;
  let fieldQuoted = false;

  const pushField = () => {
    if (!fieldQuoted && field.trim() === "") {
      row.push(null);
    } else if (field === "" && fieldQuoted) {
      row.push("");
    } else {
      row.push(field);
    }
    field = "";
    fieldQuoted = false;
  };

  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      fieldQuoted = true;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      continue;
    }
    if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      pushRow();
      continue;
    }
    if (ch === "\n") {
      pushRow();
      continue;
    }
    field += ch;
  }

  if (field.length > 0 || fieldQuoted || row.length > 0) {
    pushRow();
  }

  // Drop trailing empty lines that often appear at EOF in CSV exports.
  while (rows.length > 0 && isRowBlank(rows[rows.length - 1]!)) {
    rows.pop();
  }

  return rows;
}

function isRowBlank(row: RawCellValue[]): boolean {
  return row.every((cell) => cell === null || String(cell).trim() === "");
}

function extractRichText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return String(value ?? "");
  const record = value as { richText?: Array<{ text?: string }> };
  if (Array.isArray(record.richText)) {
    return record.richText.map((part) => part.text ?? "").join("");
  }
  return String(value);
}

function extractExcelCellValue(
  rawValue: ExcelJS.CellValue,
  counters: ExcelExtractCounters,
  evaluatedLookup?: EvaluatedFormulaCell,
): RawCellValue {
  if (rawValue === null || rawValue === undefined) return null;
  if (
    typeof rawValue === "string" ||
    typeof rawValue === "number" ||
    typeof rawValue === "boolean" ||
    rawValue instanceof Date
  ) {
    return rawValue;
  }
  if (typeof rawValue !== "object") return String(rawValue);

  const obj = rawValue as unknown as Record<string, unknown>;
  if (Array.isArray(obj.richText)) {
    return (obj.richText as Array<{ text?: string }>).map((part) => part.text ?? "").join("");
  }
  if ("error" in obj) {
    counters.formulaErrors += 1;
    return null;
  }
  if ("result" in obj || "formula" in obj || "sharedFormula" in obj) {
    const hasFormula = "formula" in obj || "sharedFormula" in obj;
    if (hasFormula) counters.formulaCount += 1;
    const result = obj.result as ExcelJS.CellValue | undefined;
    if (result === undefined) {
      if (evaluatedLookup) {
        if (evaluatedLookup.isError) {
          counters.formulaErrors += 1;
          return null;
        }
        if (hasFormula) counters.evaluatedFormulas += 1;
        return evaluatedLookup.value;
      }
      if (hasFormula) counters.uncachedFormulas += 1;
      return null;
    }
    return extractExcelCellValue(result, counters);
  }
  if ("text" in obj || "hyperlink" in obj) {
    const text = obj.text !== undefined ? extractRichText(obj.text) : "";
    if (text.trim()) return text;
    return typeof obj.hyperlink === "string" ? obj.hyperlink : null;
  }
  return String(rawValue);
}

function colLettersToNumber(letters: string): number {
  let num = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    num = num * 26 + (upper.charCodeAt(i) - 64);
  }
  return num;
}

export function parseA1Range(
  range: string,
): { r1: number; c1: number; r2: number; c2: number } | null {
  const match = range.trim().match(/^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/);
  if (!match) return null;
  const cA = colLettersToNumber(match[1]!);
  const rA = Number(match[2]);
  const cB = colLettersToNumber(match[3]!);
  const rB = Number(match[4]);
  if (!Number.isFinite(rA) || !Number.isFinite(rB) || cA <= 0 || cB <= 0 || rA <= 0 || rB <= 0) {
    return null;
  }
  return {
    r1: Math.min(rA, rB),
    c1: Math.min(cA, cB),
    r2: Math.max(rA, rB),
    c2: Math.max(cA, cB),
  };
}

function worksheetMerges(worksheet: ExcelJS.Worksheet): string[] {
  const raw = (worksheet.model as { merges?: unknown } | undefined)?.merges;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.includes(":"));
}

function normalizePreviewGridValue(value: RawCellValue): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return formatUtcDate(value);
  const text = String(value).trim();
  if (!text) return null;
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

function extractTopRows(
  rows: RawCellValue[][],
  maxRows = 15,
  maxCols = 20,
): Array<{ rowNumber: number; cells: Array<string | number | null> }> {
  const out: Array<{ rowNumber: number; cells: Array<string | number | null> }> = [];
  const limit = Math.min(rows.length, maxRows);
  for (let i = 0; i < limit; i += 1) {
    const row = rows[i] ?? [];
    if (isRowBlank(row)) continue;
    const cells = row.slice(0, maxCols).map((cell) => normalizePreviewGridValue(cell));
    out.push({ rowNumber: i + 1, cells });
  }
  return out;
}

interface ParsedXlsxResult {
  grids: RawSheetGrid[];
  hiddenSheets: SheetStructureProfile[];
  totalSheets: number;
}

const SANITIZE_MAX_ZIP_ENTRIES = 2_000;
const AUX_XLSX_PART_RE =
  /^xl\/(?:drawings|charts|chartsheets|media|comments|tables|pivotTables|pivotCache|slicers|timelines|ctrlProps|activeX|customXml|externalLinks)\//i;
const ROOT_COMMENT_PART_RE = /^xl\/comments\d*\.xml$/i;
const WORKSHEET_XML_RE = /^xl\/worksheets\/[^/]+\.xml$/i;
const WORKSHEET_RELS_RE = /^xl\/worksheets\/_rels\/[^/]+\.xml\.rels$/i;
const WORKSHEET_STRIP_TAG_RE =
  /<(?:[a-zA-Z0-9_]+:)?(?:drawing|legacyDrawing|legacyDrawingHF|picture|tableParts|controls)\b/i;
const WORKSHEET_REL_AUX_TYPE_RE =
  /<Relationship\b[^>]*\bType=["'][^"']*\/(?:drawing|vmlDrawing|comments|chart|image|table|pivotTable|ctrlProp|control|slicer|timeline)["'][^>]*?(?:\/>|>[\s\S]*?<\/Relationship>)/gi;

function stripWorksheetAuxiliaryTags(xml: string): string {
  return xml
    .replace(/<(?:[a-zA-Z0-9_]+:)?drawing\b[^>]*\/>/gi, "")
    .replace(/<(?:[a-zA-Z0-9_]+:)?drawing\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?drawing>/gi, "")
    .replace(/<(?:[a-zA-Z0-9_]+:)?legacyDrawing\b[^>]*\/>/gi, "")
    .replace(
      /<(?:[a-zA-Z0-9_]+:)?legacyDrawing\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?legacyDrawing>/gi,
      "",
    )
    .replace(/<(?:[a-zA-Z0-9_]+:)?legacyDrawingHF\b[^>]*\/>/gi, "")
    .replace(
      /<(?:[a-zA-Z0-9_]+:)?legacyDrawingHF\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?legacyDrawingHF>/gi,
      "",
    )
    .replace(/<(?:[a-zA-Z0-9_]+:)?picture\b[^>]*\/>/gi, "")
    .replace(/<(?:[a-zA-Z0-9_]+:)?picture\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?picture>/gi, "")
    .replace(/<(?:[a-zA-Z0-9_]+:)?tableParts\b[^>]*\/>/gi, "")
    .replace(
      /<(?:[a-zA-Z0-9_]+:)?tableParts\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?tableParts>/gi,
      "",
    )
    .replace(/<(?:[a-zA-Z0-9_]+:)?controls\b[^>]*\/>/gi, "")
    .replace(/<(?:[a-zA-Z0-9_]+:)?controls\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?controls>/gi, "");
}

/**
 * Strip non-data visual/metadata layers (drawings, charts, VML comments, Excel table parts,
 * pivot/control XML) from an in-memory copy of an .xlsx zip so ExcelJS 4.4 can load files
 * created by openpyxl / FineReport / Excel without crashing on `reading 'anchors'` or `'name'`.
 */
async function sanitizeXlsxBufferForExcelJs(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  const entryNames = Object.keys(zip.files);
  if (entryNames.length > SANITIZE_MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive contains too many entries (${entryNames.length})`);
  }

  for (const entryName of entryNames) {
    if (AUX_XLSX_PART_RE.test(entryName) || ROOT_COMMENT_PART_RE.test(entryName)) {
      zip.remove(entryName);
    }
  }

  for (const entryName of Object.keys(zip.files)) {
    const entry = zip.files[entryName];
    if (!entry || entry.dir) continue;
    if (WORKSHEET_XML_RE.test(entryName)) {
      const xml = await entry.async("string");
      if (WORKSHEET_STRIP_TAG_RE.test(xml)) {
        zip.file(entryName, stripWorksheetAuxiliaryTags(xml));
      }
      continue;
    }
    if (WORKSHEET_RELS_RE.test(entryName)) {
      const rels = await entry.async("string");
      const cleaned = rels.replace(WORKSHEET_REL_AUX_TYPE_RE, "");
      if (cleaned !== rels) {
        zip.file(entryName, cleaned);
      }
    }
  }

  return zip.generateAsync({ type: "nodebuffer" });
}

export async function loadXlsxWorkbook(
  buffer: Buffer,
): Promise<{ workbook: ExcelJS.Workbook; sanitized: boolean }> {
  const primaryWorkbook = new ExcelJS.Workbook();
  try {
    await primaryWorkbook.xlsx.load(Uint8Array.from(buffer).buffer);
    return { workbook: primaryWorkbook, sanitized: false };
  } catch (primaryError) {
    try {
      const sanitizedBuffer = await sanitizeXlsxBufferForExcelJs(buffer);
      const fallbackWorkbook = new ExcelJS.Workbook();
      await fallbackWorkbook.xlsx.load(Uint8Array.from(sanitizedBuffer).buffer);
      return { workbook: fallbackWorkbook, sanitized: true };
    } catch {
      throw primaryError;
    }
  }
}

async function parseXlsxGrids(buffer: Buffer, fileName: string): Promise<ParsedXlsxResult> {
  let workbook: ExcelJS.Workbook;
  try {
    ({ workbook } = await loadXlsxWorkbook(buffer));
  } catch (error) {
    throw new FileImportError(
      "PARSE_ERROR",
      `文件「${fileName}」无法作为有效的 .xlsx 解析：${error instanceof Error ? error.message : String(error)}`,
      400,
    );
  }

  const formulaEval = evaluateWorkbookFormulas(workbook);
  const grids: RawSheetGrid[] = [];
  const hiddenSheets: SheetStructureProfile[] = [];
  const totalSheets = workbook.worksheets.length;

  for (const worksheet of workbook.worksheets) {
    const state: "visible" | "hidden" | "veryHidden" =
      worksheet.state === "hidden" || worksheet.state === "veryHidden"
        ? worksheet.state
        : "visible";
    const rowCount = worksheet.rowCount;
    const colCount = worksheet.columnCount;
    const mergedRanges = worksheetMerges(worksheet);

    if (state !== "visible") {
      const hiddenCounters: ExcelExtractCounters = {
        formulaErrors: 0,
        formulaCount: 0,
        evaluatedFormulas: 0,
        uncachedFormulas: 0,
      };
      const sampleRows: RawCellValue[][] = [];
      const scanRows = Math.min(rowCount, 15);
      const scanCols = Math.min(colCount, 20);
      for (let r = 1; r <= scanRows; r += 1) {
        const wsRow = worksheet.getRow(r);
        const vals: RawCellValue[] = [];
        for (let c = 1; c <= scanCols; c += 1) {
          const cell = wsRow.getCell(c);
          const targetCell =
            cell.isMerged && cell.master && cell.address !== cell.master.address
              ? cell.master
              : cell;
          const evaluatedLookup = formulaEval.cells.get(
            `${worksheet.name}!${targetCell.row},${targetCell.col}`,
          );
          vals.push(extractExcelCellValue(targetCell.value, hiddenCounters, evaluatedLookup));
        }
        sampleRows.push(vals);
      }
      hiddenSheets.push({
        sheetName: worksheet.name,
        state,
        rowCount,
        colCount,
        mergedRangeCount: mergedRanges.length,
        mergedRanges: mergedRanges.slice(0, 60),
        headerRegionMergeCount: 0,
        multiRowHeaderLikely: false,
        horizontalDataMergeCount: 0,
        multiBlockLikely: false,
        subtotalRows: [],
        subtotalRowCount: 0,
        formulaCount: hiddenCounters.formulaCount,
        uncachedFormulaCount: hiddenCounters.uncachedFormulas,
        formulaErrorCount: hiddenCounters.formulaErrors,
        topRows: extractTopRows(sampleRows),
        complexity: "standard",
        complexityReasons: [],
      });
      continue;
    }

    if (rowCount <= 0 || colCount <= 0) continue;

    const counters: ExcelExtractCounters = {
      formulaErrors: 0,
      formulaCount: 0,
      evaluatedFormulas: 0,
      uncachedFormulas: 0,
    };
    const rows: RawCellValue[][] = [];
    const distinctBannerCounts: number[] = [];
    let hasMergedDataCells = false;
    let lastNonEmptyRowIndex = -1;

    for (let r = 1; r <= rowCount; r += 1) {
      const wsRow = worksheet.getRow(r);
      const rowValues: RawCellValue[] = new Array(colCount).fill(null);
      const distinctMasterAddresses = new Set<string>();
      let rowHasValue = false;

      for (let c = 1; c <= colCount; c += 1) {
        const cell = wsRow.getCell(c);
        const isSlaveMerge = Boolean(cell.isMerged && cell.master && cell.address !== cell.master.address);
        const targetCell = isSlaveMerge ? cell.master : cell;
        const evaluatedLookup = formulaEval.cells.get(
          `${worksheet.name}!${targetCell.row},${targetCell.col}`,
        );
        const val = extractExcelCellValue(targetCell.value, counters, evaluatedLookup);
        const normalized = typeof val === "string" && val.trim() === "" ? null : val;
        rowValues[c - 1] = normalized;
        if (normalized !== null) {
          rowHasValue = true;
          distinctMasterAddresses.add(targetCell.address);
          if (isSlaveMerge) {
            hasMergedDataCells = true;
          }
        }
      }

      // Trim trailing nulls on each row so sparse formatting columns do not inflate width.
      let lastNonNull = rowValues.length - 1;
      while (lastNonNull >= 0 && rowValues[lastNonNull] === null) {
        lastNonNull -= 1;
      }
      const trimmedRow = lastNonNull >= 0 ? rowValues.slice(0, lastNonNull + 1) : [];
      rows.push(trimmedRow);
      distinctBannerCounts.push(distinctMasterAddresses.size);
      if (rowHasValue) lastNonEmptyRowIndex = rows.length - 1;
    }

    if (lastNonEmptyRowIndex < 0) continue;
    grids.push({
      sheetName: worksheet.name,
      state,
      colCount,
      rows: rows.slice(0, lastNonEmptyRowIndex + 1),
      distinctBannerCounts: distinctBannerCounts.slice(0, lastNonEmptyRowIndex + 1),
      mergedRanges,
      hasMergedDataCells,
      formulaCount: counters.formulaCount,
      evaluatedFormulaCount: counters.evaluatedFormulas,
      uncachedFormulaCount: counters.uncachedFormulas,
      formulaErrorCount: counters.formulaErrors,
    });
  }

  return { grids, hiddenSheets, totalSheets };
}

function normalizeTextCell(value: RawCellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return formatUtcDate(value);
  return String(value).trim();
}

function detectHeaderRowIndex(grid: RawSheetGrid): number {
  const { rows, distinctBannerCounts } = grid;
  const limit = Math.min(HEADER_SCAN_LIMIT, rows.length);
  let maxCols = 0;
  for (let i = 0; i < limit; i += 1) {
    maxCols = Math.max(maxCols, rows[i]?.length ?? 0);
  }
  const minRequired = maxCols <= 1 ? 1 : Math.max(2, Math.ceil(maxCols * 0.5));

  for (let i = 0; i < limit; i += 1) {
    const row = rows[i] ?? [];
    if (isRowBlank(row)) continue;
    if (distinctBannerCounts[i]! === 1 && maxCols > 1) {
      // Single merged cell spanning across a wide table is almost always a report title banner.
      continue;
    }
    const nonEmptyTexts = row
      .map((cell) => normalizeTextCell(cell))
      .filter((text) => text.length > 0);
    const uniqueCount = new Set(nonEmptyTexts).size;
    if (uniqueCount >= minRequired) {
      return i;
    }
  }

  // Fallback: first non-blank row.
  const firstNonBlank = rows.findIndex((row) => !isRowBlank(row));
  return firstNonBlank >= 0 ? firstNonBlank : 0;
}

export function sanitizeIdentifier(
  raw: string,
  fallbackPrefix: "t" | "c",
  index?: number,
): string {
  const cleaned = raw
    .trim()
    .replace(/[^\u4e00-\u9fffA-Za-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  let candidate = cleaned;
  if (!candidate) {
    candidate = index !== undefined ? `${fallbackPrefix}_${index}` : `${fallbackPrefix}_1`;
  }
  if (/^\d/.test(candidate) || candidate.toLowerCase().startsWith("sqlite_")) {
    candidate = `${fallbackPrefix}_${candidate}`;
  }
  if (candidate.length > MAX_IDENT_LENGTH) {
    candidate = candidate.slice(0, MAX_IDENT_LENGTH).replace(/_+$/g, "") || `${fallbackPrefix}_1`;
  }
  return candidate;
}

function allocateUniqueName(
  desired: string,
  usedLower: Set<string>,
  prefix: "t" | "c",
): string {
  const base = sanitizeIdentifier(desired, prefix);
  let candidate = base;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    const tag = `_${suffix}`;
    const stem = base.slice(0, Math.max(1, MAX_IDENT_LENGTH - tag.length));
    candidate = `${stem}${tag}`;
    suffix += 1;
  }
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** ExcelJS returns serial dates as UTC Date objects; always read UTC fields to avoid off-by-one-day shifts. */
function formatUtcDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = pad2(date.getUTCMonth() + 1);
  const d = pad2(date.getUTCDate());
  const hh = date.getUTCHours();
  const mm = date.getUTCMinutes();
  const ss = date.getUTCSeconds();
  if (hh === 0 && mm === 0 && ss === 0) {
    return `${y}-${m}-${d}`;
  }
  return `${y}-${m}-${d} ${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

interface NormalizedDateMatch {
  kind: "DATE" | "DATETIME";
  iso: string;
}

function tryParseDateString(raw: string): NormalizedDateMatch | null {
  const text = raw.trim();
  if (!text) return null;

  // Match YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD, YYYY年M月D日 with optional HH:mm[:ss]
  const match = text.match(
    /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/,
  );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) return null;

  if (match[4] === undefined) {
    return { kind: "DATE", iso: `${year}-${pad2(month)}-${pad2(day)}` };
  }
  const hh = Number(match[4]);
  const mm = Number(match[5]);
  const ss = Number(match[6] ?? "0");
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
  return {
    kind: "DATETIME",
    iso: `${year}-${pad2(month)}-${pad2(day)} ${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`,
  };
}

interface ParsedNumberMatch {
  value: number;
  isInteger: boolean;
  hint?: FileColumnFormatHint;
}

function tryParseNumericString(raw: string): ParsedNumberMatch | null {
  const text = raw.trim();
  if (!text) return null;

  // Preserve leading-zero codes (e.g. 00123, 010) and long numeric IDs (15+ digits) as TEXT.
  const unsignedDigits = text.replace(/^[+-]/, "");
  if (/^0\d+$/.test(unsignedDigits)) return null;
  if (/^\d{15,}$/.test(unsignedDigits)) return null;

  // Plain integer/decimal
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
    const num = Number(text);
    if (!Number.isFinite(num)) return null;
    const isInt = !text.includes(".") && Number.isSafeInteger(num);
    if (!isInt && /^\d+$/.test(unsignedDigits)) {
      // Integer exceeding JS safe integer range must stay TEXT.
      return null;
    }
    return { value: num, isInteger: isInt };
  }

  // Thousands separated number: 1,234 or 1,234.56
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) {
    const cleaned = text.replace(/,/g, "");
    const num = Number(cleaned);
    if (!Number.isFinite(num)) return null;
    const isInt = !cleaned.includes(".") && Number.isSafeInteger(num);
    return { value: num, isInteger: isInt, hint: "thousands" };
  }

  // Currency prefix: ¥1,234.50 / ￥100 / -$99.5
  const currencyMatch = text.match(
    /^([+-]?)\s*[¥￥$]\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/,
  );
  if (currencyMatch) {
    const cleaned = `${currencyMatch[1]}${currencyMatch[2]!.replace(/,/g, "")}`;
    const num = Number(cleaned);
    if (!Number.isFinite(num)) return null;
    const isInt = !cleaned.includes(".") && Number.isSafeInteger(num);
    return { value: num, isInteger: isInt, hint: "currency" };
  }

  // Percentage: 12.5% -> 0.125
  const percentMatch = text.match(/^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)%$/);
  if (percentMatch) {
    const num = Number(percentMatch[1]!.replace(/,/g, ""));
    if (!Number.isFinite(num)) return null;
    const ratio = Number((num / 100).toPrecision(12));
    return { value: ratio, isInteger: false, hint: "percent" };
  }

  return null;
}

function rawCellToFallbackText(value: RawCellValue): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return formatUtcDate(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  const trimmed = String(value).trim();
  return trimmed === "" ? null : String(value);
}

interface ColumnAnalysis {
  type: FileColumnType;
  nullable: boolean;
  formatHint?: FileColumnFormatHint;
  sampleValues: string[];
  normalizedValues: Array<string | number | null>;
}

function collectNormalizedSamples(
  values: Array<string | number | null>,
): string[] {
  const sampleValues: string[] = [];
  const seen = new Set<string>();
  for (const val of values) {
    if (val === null || val === undefined) continue;
    const text = String(val).trim();
    if (!text) continue;
    const clipped =
      text.length > MAX_SAMPLE_VALUE_LENGTH
        ? `${text.slice(0, MAX_SAMPLE_VALUE_LENGTH - 1)}…`
        : text;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    sampleValues.push(clipped);
    if (sampleValues.length >= 3) break;
  }
  return sampleValues;
}

function analyzeColumn(rawRows: RawCellValue[][], colIndex: number): ColumnAnalysis {
  let nullable = false;
  let nonNullCount = 0;
  let allIntegers = true;
  let allNumeric = true;
  let allDates = true;
  let hasDateTime = false;
  let hasCurrency = false;
  let hasPercent = false;
  let hasThousands = false;

  const numericCandidates = new Array<number | null>(rawRows.length).fill(null);
  const dateCandidates = new Array<string | null>(rawRows.length).fill(null);
  const textFallbacks = new Array<string | null>(rawRows.length).fill(null);

  for (let r = 0; r < rawRows.length; r += 1) {
    const raw = rawRows[r]?.[colIndex] ?? null;
    const textVal = rawCellToFallbackText(raw);
    textFallbacks[r] = textVal;

    if (textVal === null) {
      nullable = true;
      continue;
    }

    nonNullCount += 1;

    // Only continue strict type inference when at least one type hypothesis is still alive
    // (within the sample window for initial decision, and for remaining rows to prevent silent loss).
    if (r >= TYPE_SAMPLE_LIMIT && !allNumeric && !allDates) {
      continue;
    }

    if (raw instanceof Date) {
      allNumeric = false;
      allIntegers = false;
      const iso = formatUtcDate(raw);
      if (iso.includes(" ")) hasDateTime = true;
      dateCandidates[r] = iso;
      continue;
    }

    if (typeof raw === "number") {
      allDates = false;
      if (!Number.isFinite(raw)) {
        allNumeric = false;
        allIntegers = false;
      } else {
        numericCandidates[r] = raw;
        if (!Number.isSafeInteger(raw)) allIntegers = false;
      }
      continue;
    }

    if (typeof raw === "boolean") {
      allDates = false;
      numericCandidates[r] = raw ? 1 : 0;
      continue;
    }

    const str = String(raw).trim();
    if (allDates) {
      const parsedDate = tryParseDateString(str);
      if (parsedDate) {
        if (parsedDate.kind === "DATETIME") hasDateTime = true;
        dateCandidates[r] = parsedDate.iso;
      } else {
        allDates = false;
      }
    }

    if (allNumeric) {
      const parsedNum = tryParseNumericString(str);
      if (parsedNum) {
        numericCandidates[r] = parsedNum.value;
        if (!parsedNum.isInteger) allIntegers = false;
        if (parsedNum.hint === "currency") hasCurrency = true;
        else if (parsedNum.hint === "percent") hasPercent = true;
        else if (parsedNum.hint === "thousands") hasThousands = true;
      } else {
        allNumeric = false;
        allIntegers = false;
      }
    }
  }

  if (nonNullCount === 0) {
    return {
      type: "TEXT",
      nullable: true,
      sampleValues: [],
      normalizedValues: textFallbacks,
    };
  }

  if (allDates) {
    const type: FileColumnType = hasDateTime ? "DATETIME" : "DATE";
    const normalizedValues = dateCandidates.map((val) => {
      if (val === null) return null;
      return hasDateTime && !val.includes(" ") ? `${val} 00:00:00` : val;
    });
    return {
      type,
      nullable,
      sampleValues: collectNormalizedSamples(normalizedValues),
      normalizedValues,
    };
  }

  if (allNumeric) {
    const type: FileColumnType = allIntegers && !hasPercent ? "INTEGER" : "REAL";
    const formatHint: FileColumnFormatHint | undefined = hasPercent
      ? "percent"
      : hasCurrency
        ? "currency"
        : hasThousands
          ? "thousands"
          : undefined;
    return {
      type,
      nullable,
      ...(formatHint ? { formatHint } : {}),
      sampleValues: collectNormalizedSamples(numericCandidates),
      normalizedValues: numericCandidates,
    };
  }

  return {
    type: "TEXT",
    nullable,
    sampleValues: collectNormalizedSamples(textFallbacks),
    normalizedValues: textFallbacks,
  };
}

function truncatePreviewCell(value: string | number | null): string | number | null {
  if (typeof value !== "string") return value;
  if (value.length <= MAX_PREVIEW_CELL_LENGTH) return value;
  return `${value.slice(0, MAX_PREVIEW_CELL_LENGTH - 1)}…`;
}

const SUBTOTAL_LABEL_RE =
  /^(?:小计|合计|总计|汇总|总汇总|本页小计|累计|subtotal|grand\s*total|total)(?:[:：\s（(].*)?$/i;
const FOOTER_NOTE_RE = /^(?:注|说明|备注|制表人?|导出时间|统计口径|数据来源)[:：]/;

function analyzeSheetStructure(input: {
  grid: RawSheetGrid;
  headerRow: number;
  effectiveCols: number;
}): SheetStructureProfile {
  const { grid, headerRow, effectiveCols } = input;
  const parsedMerges = grid.mergedRanges
    .map((range) => ({ range, box: parseA1Range(range) }))
    .filter(
      (
        entry,
      ): entry is { range: string; box: { r1: number; c1: number; r2: number; c2: number } } =>
        entry.box !== null,
    );

  const isSingleTopBanner = (box: { r1: number; c1: number; r2: number; c2: number }): boolean =>
    box.r1 === box.r2 &&
    box.r1 < headerRow &&
    box.c1 === 1 &&
    box.c2 >= Math.max(2, effectiveCols - 1);

  const headerScanTop = Math.min(10, headerRow + 2);
  let headerRegionMergeCount = 0;
  let multiRowHeaderLikely = false;
  let horizontalDataMergeCount = 0;
  const rowHorizontalMerges = new Map<number, number>();

  for (const { box } of parsedMerges) {
    if (box.r1 <= headerRow + 2) {
      headerRegionMergeCount += 1;
    }
    // Vertical merge spanning across header rows indicates multi-level composite headers.
    if (box.r1 <= headerRow && box.r2 > box.r1 && box.r2 <= headerRow + 3) {
      multiRowHeaderLikely = true;
    }
    if (box.r1 <= headerScanTop && box.c2 > box.c1) {
      rowHorizontalMerges.set(box.r1, (rowHorizontalMerges.get(box.r1) ?? 0) + 1);
      if (!isSingleTopBanner(box)) {
        multiRowHeaderLikely = true;
      }
    }
    if (box.r1 > headerRow && box.c2 > box.c1) {
      horizontalDataMergeCount += 1;
    }
  }
  for (const count of rowHorizontalMerges.values()) {
    if (count >= 2) {
      multiRowHeaderLikely = true;
      break;
    }
  }

  const subtotalRows: number[] = [];
  let subtotalRowCount = 0;
  let sawDataRow = false;
  let sawBlankAfterData = false;
  let multiBlockLikely = false;

  for (let r = headerRow; r < grid.rows.length; r += 1) {
    const row = grid.rows[r] ?? [];
    if (isRowBlank(row)) {
      if (sawDataRow) sawBlankAfterData = true;
      continue;
    }

    if (sawBlankAfterData && !multiBlockLikely) {
      const nonEmptyTexts = row.map((cell) => normalizeTextCell(cell)).filter(Boolean);
      const numericCount = row.filter(
        (cell) =>
          cell !== null &&
          (typeof cell === "number" || tryParseNumericString(normalizeTextCell(cell)) !== null),
      ).length;
      if (
        (nonEmptyTexts.length >= 2 && numericCount === 0) ||
        (nonEmptyTexts.length >= 1 && numericCount === 0 && FOOTER_NOTE_RE.test(nonEmptyTexts[0]!))
      ) {
        multiBlockLikely = true;
      }
    }
    sawDataRow = true;

    const firstCells = row
      .map((cell) => normalizeTextCell(cell))
      .filter(Boolean)
      .slice(0, 3);
    if (firstCells.some((text) => SUBTOTAL_LABEL_RE.test(text))) {
      subtotalRowCount += 1;
      if (subtotalRows.length < 10) {
        subtotalRows.push(r + 1);
      }
    }
  }

  const reasons: string[] = [];
  if (multiRowHeaderLikely) {
    reasons.push("存在多级/跨行跨列合并表头");
  }
  if (horizontalDataMergeCount > 0) {
    reasons.push(`数据区包含 ${horizontalDataMergeCount} 处横向合并单元格`);
  }
  if (subtotalRowCount > 0) {
    const sampleRowLabel = subtotalRows.slice(0, 3).map((n) => `第 ${n} 行`).join("、");
    reasons.push(`检测到 ${subtotalRowCount} 行疑似小计/合计行（如${sampleRowLabel}）`);
  }
  if (multiBlockLikely) {
    reasons.push("疑似包含多区域/多子表或表尾说明块");
  }
  if (grid.uncachedFormulaCount > 0) {
    reasons.push(`检测到 ${grid.uncachedFormulaCount} 个未缓存结果的公式单元格`);
  }
  if (grid.mergedRanges.length >= 10 && !multiRowHeaderLikely && horizontalDataMergeCount === 0) {
    reasons.push(`工作表包含较多合并单元格（${grid.mergedRanges.length} 处）`);
  }

  const complexity: WorkbookComplexity =
    multiRowHeaderLikely ||
    horizontalDataMergeCount > 0 ||
    subtotalRowCount > 0 ||
    multiBlockLikely ||
    grid.uncachedFormulaCount > 0 ||
    grid.mergedRanges.length >= 10
      ? "complex"
      : "standard";

  return {
    sheetName: grid.sheetName ?? "CSV",
    state: grid.state,
    rowCount: grid.rows.length,
    colCount: Math.max(grid.colCount, effectiveCols),
    mergedRangeCount: grid.mergedRanges.length,
    mergedRanges: grid.mergedRanges.slice(0, 60),
    headerRegionMergeCount,
    multiRowHeaderLikely,
    horizontalDataMergeCount,
    multiBlockLikely,
    subtotalRows,
    subtotalRowCount,
    formulaCount: grid.formulaCount,
    uncachedFormulaCount: grid.uncachedFormulaCount,
    formulaErrorCount: grid.formulaErrorCount,
    topRows: extractTopRows(grid.rows),
    complexity,
    complexityReasons: reasons,
  };
}

function buildTableFromGrid(input: {
  grid: RawSheetGrid;
  fileStem: string;
  multiSheet: boolean;
  requestedHeaderRow?: number;
  usedTableNames: Set<string>;
}): {
  table: ParsedTable;
  headerRow: number;
  detectedHeaderRow: number;
  sheetProfile: SheetStructureProfile;
} {
  const { grid, fileStem, multiSheet, requestedHeaderRow, usedTableNames } = input;
  const detectedIndex = detectHeaderRowIndex(grid);
  const detectedHeaderRow = detectedIndex + 1;

  let headerIndex = detectedIndex;
  if (requestedHeaderRow !== undefined && requestedHeaderRow > 0) {
    if (requestedHeaderRow > FILE_MAX_HEADER_ROW) {
      throw new FileImportError(
        "INVALID_HEADER_ROW",
        `表头行不能超过第 ${FILE_MAX_HEADER_ROW} 行`,
        400,
      );
    }
    if (requestedHeaderRow > grid.rows.length) {
      throw new FileImportError(
        "INVALID_HEADER_ROW",
        `指定的第 ${requestedHeaderRow} 行超出工作表总行数（${grid.rows.length} 行）`,
        400,
      );
    }
    headerIndex = requestedHeaderRow - 1;
  }

  const headerRawRow = grid.rows[headerIndex] ?? [];
  const dataRawRows = grid.rows.slice(headerIndex + 1).filter((row) => !isRowBlank(row));

  // Determine the effective column span across header + data rows, ignoring leading and trailing blank columns.
  let endCol = headerRawRow.length;
  for (const row of dataRawRows) {
    endCol = Math.max(endCol, row.length);
  }
  const isColumnBlank = (colIdx: number): boolean => {
    const headerText = normalizeTextCell(headerRawRow[colIdx] ?? null);
    if (headerText !== "") return false;
    return !dataRawRows.some((row) => normalizeTextCell(row[colIdx] ?? null) !== "");
  };
  while (endCol > 0 && isColumnBlank(endCol - 1)) {
    endCol -= 1;
  }
  let startCol = 0;
  while (startCol < endCol && isColumnBlank(startCol)) {
    startCol += 1;
  }
  const effectiveWidth = endCol - startCol;

  if (effectiveWidth <= 0) {
    throw new FileImportError(
      "EMPTY_FILE",
      grid.sheetName ? `工作表「${grid.sheetName}」没有可用列` : "文件没有可用列",
      400,
    );
  }
  if (effectiveWidth > FILE_MAX_COLUMNS_PER_TABLE) {
    throw new FileImportError(
      "TOO_MANY_COLUMNS",
      `单表最多支持 ${FILE_MAX_COLUMNS_PER_TABLE} 列，当前共有 ${effectiveWidth} 列`,
      400,
    );
  }

  const usedColNames = new Set<string>();
  const columnMetaBase: Array<{ colIndex: number; name: string; originalName: string }> = [];
  let renamedHeaders = 0;
  for (let c = startCol; c < endCol; c += 1) {
    const effectiveColNumber = c - startCol + 1;
    const rawText = normalizeTextCell(headerRawRow[c] ?? null);
    const originalName = rawText || `col_${effectiveColNumber}`;
    const desired = rawText
      ? sanitizeIdentifier(rawText, "c", effectiveColNumber)
      : `col_${effectiveColNumber}`;
    const uniqueName = allocateUniqueName(desired, usedColNames, "c");
    if (uniqueName !== originalName) renamedHeaders += 1;
    columnMetaBase.push({ colIndex: c, name: uniqueName, originalName });
  }

  const analyses = columnMetaBase.map((meta) => analyzeColumn(dataRawRows, meta.colIndex));
  const columns: FileTableColumn[] = columnMetaBase.map((meta, c) => {
    const analysis = analyses[c]!;
    return {
      name: meta.name,
      originalName: meta.originalName,
      type: analysis.type,
      nullable: analysis.nullable,
      ...(analysis.formatHint ? { formatHint: analysis.formatHint } : {}),
      sampleValues: analysis.sampleValues,
    };
  });

  const rows: Array<Array<string | number | null>> = [];
  for (let r = 0; r < dataRawRows.length; r += 1) {
    const row = new Array<string | number | null>(effectiveWidth);
    for (let c = 0; c < effectiveWidth; c += 1) {
      row[c] = analyses[c]!.normalizedValues[r] ?? null;
    }
    rows.push(row);
  }

  const sampleRows = rows
    .slice(0, FILE_SAMPLE_ROWS)
    .map((row) => row.map((cell) => truncatePreviewCell(cell)));

  const sheetProfile = analyzeSheetStructure({
    grid,
    headerRow: headerIndex + 1,
    effectiveCols: effectiveWidth,
  });

  const warnings: string[] = [];
  if (headerIndex > 0 && !(requestedHeaderRow && requestedHeaderRow > 0)) {
    warnings.push(`自动跳过前 ${headerIndex} 行标题/空行，将第 ${headerIndex + 1} 行识别为表头`);
  }
  if (grid.hasMergedDataCells) {
    warnings.push("检测到合并单元格，已按主单元格值填充");
  }
  if (grid.evaluatedFormulaCount > 0) {
    warnings.push(`已自动重算 ${grid.evaluatedFormulaCount} 个未缓存结果的公式单元格`);
  }
  if (grid.uncachedFormulaCount > 0) {
    warnings.push(
      `检测到 ${grid.uncachedFormulaCount} 个未缓存结果的公式单元格，SQLite 中为空值，可通过 Python 读取原始公式`,
    );
  }
  if (grid.formulaErrorCount > 0) {
    warnings.push(`检测到 ${grid.formulaErrorCount} 个公式错误单元格，已按空值处理`);
  }
  if (renamedHeaders > 0) {
    warnings.push(`部分列名已自动规范化或去重（共 ${renamedHeaders} 列）`);
  }
  if (sheetProfile.complexity === "complex") {
    warnings.push(
      `检测到复杂报表结构（${sheetProfile.complexityReasons.join("、")}），已保留原件支持 Python 沙箱直读清洗分析`,
    );
  }

  let desiredTableName = fileStem;
  let displayName = fileStem;
  if (grid.sheetName) {
    const genericSheet = GENERIC_SHEET_NAMES.has(grid.sheetName.trim().toLowerCase());
    if (multiSheet) {
      desiredTableName = `${fileStem}_${grid.sheetName}`;
      displayName = `${fileStem} - ${grid.sheetName}`;
    } else if (!genericSheet) {
      desiredTableName = grid.sheetName;
      displayName = grid.sheetName;
    }
  }
  const tableName = allocateUniqueName(desiredTableName, usedTableNames, "t");

  return {
    table: {
      tableName,
      displayName,
      sheetName: grid.sheetName,
      rowCount: rows.length,
      columns,
      sampleRows,
      warnings,
      rows,
    },
    headerRow: headerIndex + 1,
    detectedHeaderRow,
    sheetProfile,
  };
}

export async function parseUploadedFiles(
  inputs: UploadedFileInput[],
  options: ParseUploadedFilesOptions = {},
): Promise<ParseUploadedFilesResult> {
  if (inputs.length === 0) {
    throw new FileImportError("EMPTY_FILE", "请至少选择一个 Excel 或 CSV 文件", 400);
  }
  if (inputs.length > FILE_MAX_FILES_PER_UPLOAD) {
    throw new FileImportError(
      "TOO_MANY_FILES",
      `单次最多上传 ${FILE_MAX_FILES_PER_UPLOAD} 个文件`,
      400,
    );
  }

  const usedTableNames = new Set<string>(
    Array.from(options.existingTableNames ?? [], (name) => name.toLowerCase()),
  );
  const existingTableCount = options.existingTableCount ?? 0;
  const existingRowCount = options.existingRowCount ?? 0;

  const parsedFiles: ParsedFileResult[] = [];
  const allTables: ParsedTable[] = [];
  let newTableCount = 0;
  let newRowCount = 0;

  for (const input of inputs) {
    const fileName = safeBaseName(input.fileName);
    const fileType = detectFileType(fileName);
    if (input.buffer.length === 0) {
      throw new FileImportError("EMPTY_FILE", `文件「${fileName}」为空`, 400);
    }
    if (input.buffer.length > FILE_MAX_SIZE_BYTES) {
      throw new FileImportError(
        "FILE_TOO_LARGE",
        `文件「${fileName}」超过单个文件 20 MB 上限`,
        413,
      );
    }

    let grids: RawSheetGrid[];
    let hiddenSheets: SheetStructureProfile[] = [];
    let totalSheets = 1;
    if (fileType === "csv") {
      const text = decodeCsvBuffer(input.buffer);
      const rows = parseCsvText(text);
      grids =
        rows.length === 0
          ? []
          : [
              {
                sheetName: null,
                state: "visible",
                colCount: rows.reduce((max, r) => Math.max(max, r.length), 0),
                rows,
                distinctBannerCounts: rows.map(
                  (r) =>
                    new Set(
                      r.map((cell) => normalizeTextCell(cell)).filter((v) => v.length > 0),
                    ).size,
                ),
                mergedRanges: [],
                hasMergedDataCells: false,
                formulaCount: 0,
                evaluatedFormulaCount: 0,
                uncachedFormulaCount: 0,
                formulaErrorCount: 0,
              },
            ];
    } else {
      const xlsx = await parseXlsxGrids(input.buffer, fileName);
      grids = xlsx.grids;
      hiddenSheets = xlsx.hiddenSheets;
      totalSheets = xlsx.totalSheets;
    }

    if (grids.length === 0) {
      throw new FileImportError("EMPTY_FILE", `文件「${fileName}」中没有包含数据的表格`, 400);
    }

    const fileStem = path.basename(fileName, fileExtension(fileName));
    const multiSheet = grids.length > 1;
    const fileTables: ParsedTable[] = [];
    const sheetProfiles: SheetStructureProfile[] = [];
    let fileHeaderRow = 1;
    let fileDetectedHeaderRow = 1;
    let fileTotalRows = 0;

    for (let i = 0; i < grids.length; i += 1) {
      newTableCount += 1;
      if (existingTableCount + newTableCount > FILE_MAX_TABLES_PER_CONVERSATION) {
        throw new FileImportError(
          "TOO_MANY_TABLES",
          `单个会话最多支持 ${FILE_MAX_TABLES_PER_CONVERSATION} 张表`,
          400,
        );
      }

      const built = buildTableFromGrid({
        grid: grids[i]!,
        fileStem,
        multiSheet,
        requestedHeaderRow: i === 0 ? input.headerRow : undefined,
        usedTableNames,
      });

      newRowCount += built.table.rowCount;
      if (existingRowCount + newRowCount > FILE_MAX_ROWS_PER_CONVERSATION) {
        throw new FileImportError(
          "TOO_MANY_ROWS",
          `单个会话总数据行数不能超过 ${FILE_MAX_ROWS_PER_CONVERSATION.toLocaleString("en-US")} 行`,
          400,
        );
      }

      if (i === 0) {
        fileHeaderRow = built.headerRow;
        fileDetectedHeaderRow = built.detectedHeaderRow;
      }
      fileTotalRows += built.table.rowCount;
      fileTables.push(built.table);
      allTables.push(built.table);
      sheetProfiles.push(built.sheetProfile);
    }

    const allSheets = [...sheetProfiles, ...hiddenSheets];
    const fileComplexityReasons = [
      ...new Set(sheetProfiles.flatMap((sheet) => sheet.complexityReasons)),
    ];
    const fileComplexity: WorkbookComplexity = sheetProfiles.some(
      (sheet) => sheet.complexity === "complex",
    )
      ? "complex"
      : "standard";

    parsedFiles.push({
      fileName,
      fileType,
      sizeBytes: input.buffer.length,
      headerRow: fileHeaderRow,
      detectedHeaderRow: fileDetectedHeaderRow,
      tableCount: fileTables.length,
      rowCount: fileTotalRows,
      tables: fileTables,
      profile: {
        fileName,
        fileType,
        complexity: fileComplexity,
        complexityReasons: fileComplexityReasons,
        sheetCount: fileType === "csv" ? 1 : Math.max(totalSheets, allSheets.length),
        hiddenSheetCount: hiddenSheets.length,
        sheets: allSheets,
      },
    });
  }

  return {
    files: parsedFiles,
    allTables,
    totalTables: newTableCount,
    totalRows: newRowCount,
  };
}
