import type ExcelJS from "exceljs";
import { Type, type Static } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { resolveUserAccess } from "../../auth/access.js";
import {
  findConversationFile,
  listConversationFiles,
} from "../../db/repositories/conversation-files.js";
import { findUserById } from "../../db/repositories/users.js";
import {
  evaluateWorkbookFormulas,
  type EvaluatedFormulaCell,
} from "../../services/excel-formula.js";
import {
  decodeCsvBuffer,
  loadXlsxWorkbook,
  parseA1Range,
  parseCsvText,
} from "../../services/file-import.js";
import {
  conversationRawFileExists,
  readConversationRawFile,
  readConversationRawProfile,
} from "../../services/file-store.js";
import { authorizeFileConversationAccess } from "../../services/query-service.js";
import {
  errorMessage,
  errorResult,
  isFileToolContext,
  safeJsonStringify,
  textResult,
  type AgentToolContext,
} from "./context.js";

const MAX_INSPECT_BYTES = 24 * 1024;
const MAX_CELL_TEXT_CHARS = 80;
const MAX_MERGES_IN_RESPONSE = 80;

const inspectExcelParameters = Type.Object({
  fileId: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        "可选：文件 ID（来自 db_schema 的 rawFiles 或无参调用 inspect_excel）；省略时列出当前会话全部文件与结构概览",
    }),
  ),
  sheet: Type.Optional(
    Type.String({
      minLength: 1,
      description: "可选：工作表名称（支持查看隐藏表；默认取第一个可见工作表）",
    }),
  ),
  rowStart: Type.Optional(
    Type.Integer({ minimum: 1, description: "起始行号（从 1 开始，默认 1）" }),
  ),
  rowEnd: Type.Optional(
    Type.Integer({ minimum: 1, description: "结束行号（默认 25，单次最多返回 50 行）" }),
  ),
  colStart: Type.Optional(
    Type.Integer({ minimum: 1, description: "起始列号（从 1 开始，默认 1）" }),
  ),
  colEnd: Type.Optional(
    Type.Integer({ minimum: 1, description: "结束列号（默认 20，单次最多返回 30 列）" }),
  ),
  includeStyles: Type.Optional(
    Type.Boolean({ description: "是否返回单元格加粗、缩进与填充底色信息（默认 false）" }),
  ),
});

export type InspectExcelParams = Static<typeof inspectExcelParameters>;

export interface InspectExcelDetails {
  fileId?: string;
  fileName?: string;
  sheet?: string;
  code?: string;
  message?: string;
}

interface InspectedCellStyle {
  bold?: boolean;
  indent?: number;
  fill?: string;
}

interface InspectedRow {
  rowNumber: number;
  cells: Record<string, string | number | boolean>;
  styles?: Record<string, InspectedCellStyle>;
}

function colNumberToLetters(col: number): string {
  let num = col;
  let letters = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters || "A";
}

function clipText(text: string): string {
  return text.length > MAX_CELL_TEXT_CHARS
    ? `${text.slice(0, MAX_CELL_TEXT_CHARS - 1)}…`
    : text;
}

function formatUtcDateShort(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const hh = date.getUTCHours();
  const mm = date.getUTCMinutes();
  const ss = date.getUTCSeconds();
  if (hh === 0 && mm === 0 && ss === 0) return `${y}-${m}-${d}`;
  return `${y}-${m}-${d} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function formatExcelScalar(
  rawValue: unknown,
  evaluatedCell?: EvaluatedFormulaCell,
): string | number | boolean | null {
  if (rawValue === null || rawValue === undefined) return null;
  if (typeof rawValue === "number") return Number.isFinite(rawValue) ? rawValue : null;
  if (typeof rawValue === "boolean") return rawValue;
  if (rawValue instanceof Date) return formatUtcDateShort(rawValue);
  if (typeof rawValue === "string") {
    const trimmed = rawValue.trim();
    return trimmed ? clipText(trimmed) : null;
  }
  if (typeof rawValue !== "object") return clipText(String(rawValue));

  const obj = rawValue as Record<string, unknown>;
  if (Array.isArray(obj.richText)) {
    const joined = (obj.richText as Array<{ text?: string }>).map((p) => p.text ?? "").join("").trim();
    return joined ? clipText(joined) : null;
  }
  if ("error" in obj) {
    return `[error:${String(obj.error)}]`;
  }
  if ("result" in obj || "formula" in obj || "sharedFormula" in obj) {
    const formulaText =
      typeof obj.formula === "string"
        ? `=${obj.formula}`
        : typeof obj.sharedFormula === "string"
          ? `=${obj.sharedFormula}`
          : "formula";
    let prefix: string;
    if (obj.result !== undefined && obj.result !== null) {
      const resultVal = formatExcelScalar(obj.result);
      prefix = resultVal === null ? "null" : String(resultVal);
    } else if (evaluatedCell) {
      if (evaluatedCell.isError) {
        prefix = "[error]";
      } else {
        const evalVal = formatExcelScalar(evaluatedCell.value);
        prefix = evalVal === null ? "null" : String(evalVal);
      }
    } else {
      prefix = "null";
    }
    return clipText(`${prefix} [formula:${formulaText}]`);
  }
  if ("text" in obj || "hyperlink" in obj) {
    const text = obj.text !== undefined ? formatExcelScalar(obj.text) : null;
    if (text !== null) return text;
    return typeof obj.hyperlink === "string" ? clipText(obj.hyperlink) : null;
  }
  return clipText(String(rawValue));
}

function extractCellStyle(cell: ExcelJS.Cell): InspectedCellStyle | null {
  const out: InspectedCellStyle = {};
  if (cell.font?.bold) out.bold = true;
  const indent = cell.alignment?.indent;
  if (typeof indent === "number" && indent > 0) out.indent = indent;
  const fill = cell.fill as { type?: string; pattern?: string; fgColor?: { argb?: string; theme?: number } } | undefined;
  if (fill && fill.type === "pattern" && fill.pattern && fill.pattern !== "none") {
    const argb = fill.fgColor?.argb;
    if (typeof argb === "string" && argb.trim()) {
      out.fill = `#${argb.trim()}`;
    } else if (typeof fill.fgColor?.theme === "number") {
      out.fill = `theme:${fill.fgColor.theme}`;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function boundJsonPayload(payload: Record<string, unknown> & { rows: InspectedRow[] }): {
  text: string;
  truncated: boolean;
} {
  let truncated = false;
  let text = safeJsonStringify({ ...payload, truncated });
  while (Buffer.byteLength(text, "utf8") > MAX_INSPECT_BYTES && payload.rows.length > 1) {
    payload.rows.pop();
    truncated = true;
    text = safeJsonStringify({ ...payload, truncated });
  }
  return { text, truncated };
}

export function createInspectExcelTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof inspectExcelParameters, InspectExcelDetails> {
  return {
    name: "inspect_excel",
    label: "探测 Excel 结构",
    description:
      "查看当前文件分析会话中上传的原始 Excel/CSV 文件结构、工作表清单（含隐藏表）、合并单元格区间、原始行列窗口数据（含公式文本及可选样式缩进/底色），用于处理多级复合表头、交叉表、小计合计行或多区域拼接等复杂报表。",
    parameters: inspectExcelParameters,
    async execute(_toolCallId, params) {
      if (!isFileToolContext(ctx)) {
        return errorResult<InspectExcelDetails>(
          "INVALID_SESSION",
          "当前不是文件分析会话，无法探测上传文件结构",
          { code: "INVALID_SESSION" },
        );
      }
      const denied = authorizeFileConversationAccess(ctx.db, ctx.userId, ctx.conversationId);
      if (denied) {
        return errorResult<InspectExcelDetails>("CONVERSATION_FORBIDDEN", denied, {
          code: "CONVERSATION_FORBIDDEN",
          message: denied,
        });
      }

      const user = findUserById(ctx.db, ctx.userId);
      const access = user ? resolveUserAccess(ctx.db, user) : null;
      const canUsePythonAnalyze = Boolean(
        ctx.config.codeAnalysisEnabled &&
          ctx.sandboxRunner &&
          access?.permissions.has("analysis.code.run"),
      );

      if (!params.fileId) {
        const files = listConversationFiles(ctx.db, ctx.conversationId);
        const enriched = await Promise.all(
          files.map(async (file) => {
            const [hasRawFile, profile] = await Promise.all([
              conversationRawFileExists(ctx.config.dataDir, ctx.conversationId, file.id, file.fileType),
              readConversationRawProfile(ctx.config.dataDir, ctx.conversationId, file.id),
            ]);
            return {
              fileId: file.id,
              fileName: file.fileName,
              fileType: file.fileType,
              sizeBytes: file.sizeBytes,
              hasRawFile,
              complexity: profile?.complexity ?? "standard",
              complexityReasons: profile?.complexityReasons ?? [],
              sheetCount: profile?.sheetCount ?? file.tableCount,
              hiddenSheetCount: profile?.hiddenSheetCount ?? 0,
              sheets:
                profile?.sheets.map((s) => ({
                  sheetName: s.sheetName,
                  state: s.state,
                  rowCount: s.rowCount,
                  colCount: s.colCount,
                  mergedRangeCount: s.mergedRangeCount,
                  multiRowHeaderLikely: s.multiRowHeaderLikely,
                  subtotalRowCount: s.subtotalRowCount,
                  multiBlockLikely: s.multiBlockLikely,
                  uncachedFormulaCount: s.uncachedFormulaCount,
                  complexity: s.complexity,
                })) ?? [],
            };
          }),
        );
        return textResult(
          safeJsonStringify({
            fileCount: enriched.length,
            canUsePythonAnalyze,
            files: enriched,
            ...(canUsePythonAnalyze
              ? {
                  pythonHint:
                    "复杂表格可先调用 inspect_excel(fileId=...) 读取原始行列与合并范围，再在 python_analyze 中传入 inputs:[{alias:'raw', fileId:'...'}] 用 openpyxl/pandas 清洗并输出 columns.json + result.jsonl。",
                }
              : {}),
          }),
          {
            message: `当前会话共有 ${enriched.length} 个文件`,
          },
        );
      }

      const fileRow = findConversationFile(
        ctx.db,
        params.fileId,
        ctx.conversationId,
        ctx.userId,
      );
      if (!fileRow) {
        return errorResult<InspectExcelDetails>(
          "FILE_NOT_FOUND",
          `未找到文件 ${params.fileId} 或它不属于当前会话`,
          { fileId: params.fileId, code: "FILE_NOT_FOUND" },
        );
      }

      const buffer = await readConversationRawFile(
        ctx.config.dataDir,
        ctx.conversationId,
        fileRow.id,
        fileRow.fileType,
      );
      if (!buffer) {
        return errorResult<InspectExcelDetails>(
          "RAW_FILE_NOT_FOUND",
          `文件「${fileRow.fileName}」未保留原始文件（可能为历史会话或已清理），仅可查询已导入的 SQLite 表`,
          { fileId: fileRow.id, fileName: fileRow.fileName, code: "RAW_FILE_NOT_FOUND" },
        );
      }

      const rowStart = Math.max(1, params.rowStart ?? 1);
      const rowEnd = Math.min(rowStart + 49, Math.max(rowStart, params.rowEnd ?? 25));
      const colStart = Math.max(1, params.colStart ?? 1);
      const colEnd = Math.min(colStart + 29, Math.max(colStart, params.colEnd ?? 20));
      const pythonHint = canUsePythonAnalyze
        ? `可在 python_analyze 中通过 inputs:[{alias:"raw", fileId:"${fileRow.id}"}] 挂载 ${fileRow.fileType.toUpperCase()} 原件（位于 DC_INPUT_DIR/raw.${fileRow.fileType}）进行清洗、拆分与建模。`
        : "当前未开启 Python 代码分析沙箱（或缺少 analysis.code.run 权限），仅可基于原始结构说明现状或尝试 SQL 查询已导入表。";

      if (fileRow.fileType === "csv") {
        const csvRows = parseCsvText(decodeCsvBuffer(buffer));
        const maxCols = csvRows.reduce((max, r) => Math.max(max, r.length), 0);
        const effRowEnd = Math.min(rowEnd, csvRows.length);
        const effColEnd = Math.min(colEnd, maxCols);
        const rows: InspectedRow[] = [];
        for (let r = rowStart; r <= effRowEnd; r += 1) {
          const rawRow = csvRows[r - 1] ?? [];
          const cells: Record<string, string | number | boolean> = {};
          for (let c = colStart; c <= effColEnd; c += 1) {
            const val = formatExcelScalar(rawRow[c - 1]);
            if (val !== null) {
              cells[colNumberToLetters(c)] = val;
            }
          }
          if (Object.keys(cells).length > 0) {
            rows.push({ rowNumber: r, cells });
          }
        }
        const bounded = boundJsonPayload({
          fileId: fileRow.id,
          fileName: fileRow.fileName,
          fileType: "csv",
          canUsePythonAnalyze,
          pythonHint,
          sheets: [
            {
              name: "CSV",
              state: "visible",
              rowCount: csvRows.length,
              colCount: maxCols,
              mergedRangeCount: 0,
            },
          ],
          targetSheet: {
            name: "CSV",
            state: "visible",
            rowCount: csvRows.length,
            colCount: maxCols,
            window: { rowStart, rowEnd: effRowEnd, colStart, colEnd: effColEnd },
          },
          mergedRanges: [],
          totalMergedRanges: 0,
          rows,
        });
        return textResult(bounded.text, {
          fileId: fileRow.id,
          fileName: fileRow.fileName,
          sheet: "CSV",
          message: `已探测「${fileRow.fileName}」第 ${rowStart}-${effRowEnd} 行`,
        });
      }

      let workbook: Awaited<ReturnType<typeof loadXlsxWorkbook>>["workbook"];
      try {
        ({ workbook } = await loadXlsxWorkbook(buffer));
      } catch (error) {
        return errorResult<InspectExcelDetails>(
          "PARSE_ERROR",
          `读取原始工作簿「${fileRow.fileName}」失败：${errorMessage(error)}`,
          { fileId: fileRow.id, fileName: fileRow.fileName, code: "PARSE_ERROR" },
        );
      }

      if (workbook.worksheets.length === 0) {
        return errorResult<InspectExcelDetails>(
          "EMPTY_FILE",
          `工作簿「${fileRow.fileName}」不包含任何工作表`,
          { fileId: fileRow.id, fileName: fileRow.fileName, code: "EMPTY_FILE" },
        );
      }

      const formulaEval = evaluateWorkbookFormulas(workbook);

      const sheetsOverview = workbook.worksheets.map((ws) => {
        const merges = (ws.model as { merges?: unknown } | undefined)?.merges;
        const mergeList = Array.isArray(merges)
          ? merges.filter((m): m is string => typeof m === "string")
          : [];
        const state: "visible" | "hidden" | "veryHidden" =
          ws.state === "hidden" || ws.state === "veryHidden" ? ws.state : "visible";
        return {
          name: ws.name,
          state,
          rowCount: ws.rowCount,
          colCount: ws.columnCount,
          mergedRangeCount: mergeList.length,
          mergeList,
          ws,
        };
      });

      let target = sheetsOverview.find((s) => s.state === "visible") ?? sheetsOverview[0]!;
      if (params.sheet) {
        const wanted = params.sheet.trim().toLowerCase();
        const found = sheetsOverview.find((s) => s.name.trim().toLowerCase() === wanted);
        if (!found) {
          return errorResult<InspectExcelDetails>(
            "SHEET_NOT_FOUND",
            `工作表「${params.sheet}」不存在，可用工作表：${sheetsOverview.map((s) => s.name).join("、")}`,
            { fileId: fileRow.id, fileName: fileRow.fileName, sheet: params.sheet, code: "SHEET_NOT_FOUND" },
          );
        }
        target = found;
      }

      const ws = target.ws;
      const effRowEnd = Math.min(rowEnd, ws.rowCount);
      const effColEnd = Math.min(colEnd, ws.columnCount);

      const windowMerges = target.mergeList
        .filter((range) => {
          const box = parseA1Range(range);
          if (!box) return false;
          return box.r2 >= rowStart && box.r1 <= effRowEnd && box.c2 >= colStart && box.c1 <= effColEnd;
        })
        .slice(0, MAX_MERGES_IN_RESPONSE);

      const rows: InspectedRow[] = [];
      for (let r = rowStart; r <= effRowEnd; r += 1) {
        const wsRow = ws.getRow(r);
        const cells: Record<string, string | number | boolean> = {};
        const styles: Record<string, InspectedCellStyle> = {};
        for (let c = colStart; c <= effColEnd; c += 1) {
          const cell = wsRow.getCell(c);
          const colKey = colNumberToLetters(c);
          const isSlaveMerge = Boolean(
            cell.isMerged && cell.master && cell.address !== cell.master.address,
          );
          if (isSlaveMerge) {
            const masterEvaluated = formulaEval.cells.get(
              `${ws.name}!${cell.master.row},${cell.master.col}`,
            );
            const masterVal = formatExcelScalar(cell.master.value, masterEvaluated);
            if (masterVal !== null) {
              cells[colKey] = `[merged<-${cell.master.address}]`;
            }
          } else {
            const evaluated = formulaEval.cells.get(`${ws.name}!${r},${c}`);
            const val = formatExcelScalar(cell.value, evaluated);
            if (val !== null) {
              cells[colKey] = val;
            }
          }
          if (params.includeStyles) {
            const style = extractCellStyle(cell);
            if (style && (cells[colKey] !== undefined || style.fill)) {
              styles[colKey] = style;
            }
          }
        }
        if (Object.keys(cells).length > 0 || Object.keys(styles).length > 0) {
          rows.push({
            rowNumber: r,
            cells,
            ...(params.includeStyles && Object.keys(styles).length > 0 ? { styles } : {}),
          });
        }
      }

      const bounded = boundJsonPayload({
        fileId: fileRow.id,
        fileName: fileRow.fileName,
        fileType: "xlsx",
        canUsePythonAnalyze,
        pythonHint,
        sheets: sheetsOverview.map(({ name, state, rowCount, colCount, mergedRangeCount }) => ({
          name,
          state,
          rowCount,
          colCount,
          mergedRangeCount,
        })),
        targetSheet: {
          name: target.name,
          state: target.state,
          rowCount: ws.rowCount,
          colCount: ws.columnCount,
          window: { rowStart, rowEnd: effRowEnd, colStart, colEnd: effColEnd },
        },
        mergedRanges: windowMerges,
        totalMergedRanges: target.mergedRangeCount,
        rows,
      });

      return textResult(bounded.text, {
        fileId: fileRow.id,
        fileName: fileRow.fileName,
        sheet: target.name,
        message: `已探测「${fileRow.fileName}」工作表「${target.name}」第 ${rowStart}-${effRowEnd} 行（${target.mergedRangeCount} 处合并单元格）`,
      });
    },
  };
}
