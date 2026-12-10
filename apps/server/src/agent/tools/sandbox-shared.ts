import { Type } from "typebox";
import { findDatasource } from "../../db/repositories/datasources.js";
import { findConversationAttachment } from "../../db/repositories/conversation-attachments.js";
import { findConversationFile } from "../../db/repositories/conversation-files.js";
import { findRun, saveRunScopeSnapshot } from "../../db/repositories/runs.js";
import type { ColumnInfo, ColumnType } from "../../services/artifacts.js";
import { readParsedAttachment } from "../../services/attachment-store.js";
import { hydrateXlsxFormulasIfNeeded } from "../../services/excel-formula.js";
import { readConversationRawFile } from "../../services/file-store.js";
import { authorizeFileConversationAccess } from "../../services/query-service.js";
import {
  datasourcePolicyHashFrom,
  parseScopeSnapshot,
  userDepartmentScope,
  type ScopeSnapshot,
} from "../../services/data-scope.js";
import { artifactRunVisible } from "../../services/scope-access.js";
import {
  isValidPngBuffer,
  type SandboxExecuteResult,
  type SandboxInputDataset,
  type SandboxInputRawFile,
} from "../skill-sandbox.js";
import { errorMessage, isFileToolContext, type AgentToolContext } from "./context.js";

export const SANDBOX_MAX_INPUTS = 5;
export const SANDBOX_MAX_PARAMS_BYTES = 16 * 1024;
export const SANDBOX_PREVIEW_ROW_LIMIT = 20;
const ALIAS_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const VALID_COLUMN_TYPES = new Set<ColumnType>([
  "number",
  "string",
  "boolean",
  "date",
  "json",
  "unknown",
]);

export const sandboxInputItemSchema = Type.Object({
  alias: Type.String({
    minLength: 1,
    maxLength: 32,
    description: "传给脚本的数据集/文件别名（如 sales 或 report），脚本从 inputs/<alias>.jsonl 或 inputs/<alias>.xlsx 读取",
  }),
  artifactId: Type.Optional(
    Type.String({
      minLength: 1,
      description: "当前会话中 db_query 或前置分析产出的 result 类型 artifactId（与 attachmentId / fileId 三选一）",
    }),
  ),
  attachmentId: Type.Optional(
    Type.String({
      minLength: 1,
      description: "当前会话附件 ID（用于将 Word/PDF 中提取的表格传入 Python 沙箱分析）",
    }),
  ),
  tableId: Type.Optional(
    Type.String({
      minLength: 1,
      description: "配合 attachmentId 使用：附件提取的表格 ID（如 table_1）",
    }),
  ),
  fileId: Type.Optional(
    Type.String({
      minLength: 1,
      description: "当前文件分析会话的上传文件 ID（将原始 .xlsx/.csv 挂载到 DC_INPUT_DIR/<alias>.<ext> 供 openpyxl/pandas 清洗分析）",
    }),
  ),
});

export interface SandboxInputItem {
  alias: string;
  artifactId?: string;
  attachmentId?: string;
  tableId?: string;
  fileId?: string;
}

export interface PersistedSandboxImage {
  artifactId: string;
  title: string;
  mimeType: "image/png";
  sizeBytes: number;
  width?: number;
  height?: number;
}

export interface TruncatedSandboxInput {
  alias: string;
  artifactId: string;
  rowCount: number;
}

export type PrepareInputsResult =
  | {
      ok: true;
      datasets: SandboxInputDataset[];
      rawFiles: SandboxInputRawFile[];
      truncatedInputs: TruncatedSandboxInput[];
    }
  | { ok: false; code: string; message: string; auditStatus: "rejected" | "error" };

export function buildTruncatedInputWarning(
  truncatedInputs: TruncatedSandboxInput[],
): string | undefined {
  if (truncatedInputs.length === 0) return undefined;
  const labels = truncatedInputs
    .map((item) => `${item.alias}(${item.artifactId}, ${item.rowCount} 行)`)
    .join("、");
  return `注意：输入数据集 ${labels} 来源的查询结果已被截断（truncated=true），仅包含部分样本而非全量数据。严禁直接基于该样本计算全量 COUNT/SUM/AVG 等总计结论；如需全量聚合请改用 db_query 先在数据库内预聚合，或在回答中明确标注基于截断样本。`;
}

export type PersistOutputsResult =
  | {
      ok: true;
      artifactId?: string;
      columns?: ColumnInfo[];
      rowCount?: number;
      truncated?: boolean;
      previewRows?: unknown[][];
      images: PersistedSandboxImage[];
    }
  | { ok: false; code: string; message: string };

function inferColumnType(value: unknown): ColumnType {
  if (typeof value === "number" || typeof value === "bigint") return "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string") return "string";
  if (value instanceof Date) return "date";
  if (value !== null && typeof value === "object") return "json";
  return "unknown";
}

function normalizeOutputColumns(
  rawColumns: unknown,
  parsedRows: Array<Record<string, unknown> | unknown[]>,
): ColumnInfo[] {
  if (Array.isArray(rawColumns) && rawColumns.length > 0) {
    const out: ColumnInfo[] = [];
    for (const entry of rawColumns) {
      if (typeof entry === "string" && entry.trim()) {
        out.push({ name: entry.trim(), type: "unknown" });
      } else if (entry && typeof entry === "object") {
        const obj = entry as { name?: unknown; type?: unknown };
        if (typeof obj.name === "string" && obj.name.trim()) {
          const type =
            typeof obj.type === "string" && VALID_COLUMN_TYPES.has(obj.type as ColumnType)
              ? (obj.type as ColumnType)
              : "unknown";
          out.push({ name: obj.name.trim(), type });
        }
      }
    }
    if (out.length > 0) return out;
  }

  const first = parsedRows[0];
  if (first && !Array.isArray(first)) {
    const keys = Object.keys(first);
    return keys.map((name) => {
      const sample = parsedRows.find(
        (r) => !Array.isArray(r) && r[name] !== null && r[name] !== undefined,
      );
      const val = sample && !Array.isArray(sample) ? sample[name] : undefined;
      return { name, type: inferColumnType(val) };
    });
  }
  if (Array.isArray(first)) {
    return first.map((_, index) => ({
      name: `col_${index + 1}`,
      type: inferColumnType(first[index]),
    }));
  }
  return [];
}

function jsonCellReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString("base64");
  return value;
}

/**
 * Validate input artifacts, enforce ownership + department scope visibility,
 * inherit `ScopeSnapshot` onto the current run, and serialize bounded JSONL payloads.
 */
export async function prepareSandboxInputs(input: {
  ctx: AgentToolContext;
  isAdmin: boolean;
  inputItems: SandboxInputItem[];
  maxInputRows: number;
  maxInputBytes: number;
}): Promise<PrepareInputsResult> {
  const { ctx, isAdmin, inputItems, maxInputRows, maxInputBytes } = input;
  if (inputItems.length > SANDBOX_MAX_INPUTS) {
    return {
      ok: false,
      code: "VALIDATION",
      message: `inputs 最多支持 ${SANDBOX_MAX_INPUTS} 个输入数据集`,
      auditStatus: "rejected",
    };
  }

  const datasource = ctx.datasourceId ? findDatasource(ctx.db, ctx.datasourceId) : undefined;
  const enforceDataScope = datasource?.dataScopeMode === "enabled" && !isAdmin;

  const seenAliases = new Set<string>();
  const datasets: SandboxInputDataset[] = [];
  const rawFiles: SandboxInputRawFile[] = [];
  const truncatedInputs: TruncatedSandboxInput[] = [];
  const inputSnapshots: ScopeSnapshot[] = [];
  let totalInputBytes = 0;

  for (const item of inputItems) {
    if (!ALIAS_PATTERN.test(item.alias) || seenAliases.has(item.alias)) {
      return {
        ok: false,
        code: "VALIDATION",
        message: `非法的或重复的输入数据集别名「${item.alias}」`,
        auditStatus: "rejected",
      };
    }
    seenAliases.add(item.alias);

    if (item.fileId) {
      if (!isFileToolContext(ctx)) {
        return {
          ok: false,
          code: "FILE_NOT_FOUND",
          message: "仅文件分析会话支持挂载原始上传文件",
          auditStatus: "rejected",
        };
      }
      const denied = authorizeFileConversationAccess(ctx.db, ctx.userId, ctx.conversationId);
      if (denied) {
        return {
          ok: false,
          code: "FORBIDDEN",
          message: denied,
          auditStatus: "rejected",
        };
      }
      const fileRow = findConversationFile(
        ctx.db,
        item.fileId,
        ctx.conversationId,
        ctx.userId,
      );
      if (!fileRow) {
        return {
          ok: false,
          code: "FILE_NOT_FOUND",
          message: `未找到文件 ${item.fileId} 或它不属于当前会话`,
          auditStatus: "rejected",
        };
      }
      const buf = await readConversationRawFile(
        ctx.config.dataDir,
        ctx.conversationId,
        fileRow.id,
        fileRow.fileType,
      );
      if (!buf) {
        return {
          ok: false,
          code: "RAW_FILE_NOT_FOUND",
          message: `文件「${fileRow.fileName}」未保留原始文件，无法挂载到沙箱`,
          auditStatus: "rejected",
        };
      }
      let mountBuf = buf;
      if (fileRow.fileType === "xlsx") {
        try {
          mountBuf = await hydrateXlsxFormulasIfNeeded(buf);
        } catch {
          mountBuf = buf;
        }
      }
      totalInputBytes += mountBuf.length;
      if (totalInputBytes > maxInputBytes) {
        return {
          ok: false,
          code: "INPUT_TOO_LARGE",
          message: `输入数据集总体积超过 ${Math.floor(maxInputBytes / (1024 * 1024))} MB 上限`,
          auditStatus: "rejected",
        };
      }
      rawFiles.push({
        alias: item.alias,
        originalFileName: fileRow.fileName,
        fileType: fileRow.fileType,
        sizeBytes: mountBuf.length,
        dataBase64: mountBuf.toString("base64"),
      });
      continue;
    }

    if (item.attachmentId) {
      const tableId = item.tableId?.trim() || "table_1";
      const attachment = findConversationAttachment(
        ctx.db,
        item.attachmentId,
        ctx.conversationId,
        ctx.userId,
      );
      if (!attachment || attachment.status !== "ready") {
        return {
          ok: false,
          code: "ARTIFACT_NOT_FOUND",
          message: `未找到附件 ${item.attachmentId} 或它不属于当前会话`,
          auditStatus: "rejected",
        };
      }
      const parsed = await readParsedAttachment(ctx.config.dataDir, attachment.id);
      const table = parsed?.tables.find((t) => t.tableId === tableId);
      if (!table) {
        return {
          ok: false,
          code: "ARTIFACT_NOT_FOUND",
          message: `附件「${attachment.fileName}」中未找到表格 ${tableId}`,
          auditStatus: "rejected",
        };
      }
      const columns: ColumnInfo[] = table.columns.map((col) => ({
        name: col.name,
        type: col.type === "number" ? "number" : "string",
      }));
      const lines: string[] = [];
      let rowCount = 0;
      for (const row of table.rows) {
        rowCount += 1;
        if (rowCount > maxInputRows) {
          return {
            ok: false,
            code: "INPUT_TOO_LARGE",
            message: `输入数据集「${item.alias}」超过 ${maxInputRows} 行上限`,
            auditStatus: "rejected",
          };
        }
        const record: Record<string, unknown> = {};
        for (let i = 0; i < columns.length; i += 1) {
          record[columns[i]!.name] = row[i] ?? null;
        }
        const line = JSON.stringify(record, jsonCellReplacer);
        totalInputBytes += Buffer.byteLength(line, "utf8") + 1;
        if (totalInputBytes > maxInputBytes) {
          return {
            ok: false,
            code: "INPUT_TOO_LARGE",
            message: `输入数据集总体积超过 ${Math.floor(maxInputBytes / (1024 * 1024))} MB 上限`,
            auditStatus: "rejected",
          };
        }
        lines.push(line);
      }
      datasets.push({
        alias: item.alias,
        columns,
        rowCount,
        truncated: false,
        jsonl: lines.join("\n"),
      });
      continue;
    }

    if (!item.artifactId) {
      return {
        ok: false,
        code: "VALIDATION",
        message: `输入数据集「${item.alias}」必须提供 artifactId、attachmentId 或 fileId`,
        auditStatus: "rejected",
      };
    }

    const artifact = ctx.artifacts.get(item.artifactId);
    if (
      !artifact ||
      artifact.userId !== ctx.userId ||
      artifact.conversationId !== ctx.conversationId ||
      !artifactRunVisible(ctx.db, artifact.runId, isAdmin)
    ) {
      return {
        ok: false,
        code: "ARTIFACT_NOT_FOUND",
        message: `未找到查询结果 ${item.artifactId}，或它不属于当前会话/超出当前数据权限范围`,
        auditStatus: "rejected",
      };
    }
    if (artifact.kind !== "result") {
      return {
        ok: false,
        code: "INVALID_ARTIFACT_KIND",
        message: `artifact ${item.artifactId} 不是查询结果（result），不能作为脚本输入`,
        auditStatus: "rejected",
      };
    }

    if (enforceDataScope) {
      const inputRun = artifact.runId ? findRun(ctx.db, artifact.runId) : undefined;
      const snapshot = inputRun ? parseScopeSnapshot(inputRun.scopeSnapshot) : null;
      if (!snapshot || snapshot.departments.length === 0) {
        return {
          ok: false,
          code: "DATA_SCOPE_NOT_VISIBLE",
          message: `输入结果 ${item.artifactId} 缺少有效的数据范围快照，拒绝传入脚本`,
          auditStatus: "rejected",
        };
      }
      inputSnapshots.push(snapshot);
    }

    const lines: string[] = [];
    let rowCount = 0;
    try {
      for await (const row of ctx.artifacts.openRows(artifact.id)) {
        rowCount += 1;
        if (rowCount > maxInputRows) {
          return {
            ok: false,
            code: "INPUT_TOO_LARGE",
            message: `输入数据集「${item.alias}」超过 ${maxInputRows} 行上限`,
            auditStatus: "rejected",
          };
        }
        const record: Record<string, unknown> = {};
        for (let i = 0; i < artifact.columns.length; i += 1) {
          record[artifact.columns[i]!.name] = row[i] ?? null;
        }
        const line = JSON.stringify(record, jsonCellReplacer);
        totalInputBytes += Buffer.byteLength(line, "utf8") + 1;
        if (totalInputBytes > maxInputBytes) {
          return {
            ok: false,
            code: "INPUT_TOO_LARGE",
            message: `输入数据集总体积超过 ${Math.floor(maxInputBytes / (1024 * 1024))} MB 上限`,
            auditStatus: "rejected",
          };
        }
        lines.push(line);
      }
    } catch (err) {
      return {
        ok: false,
        code: "ARTIFACT_READ_ERROR",
        message: `读取输入结果 ${item.artifactId} 失败：${errorMessage(err)}`,
        auditStatus: "error",
      };
    }

    const isTruncated = Boolean(artifact.truncated);
    if (isTruncated) {
      truncatedInputs.push({
        alias: item.alias,
        artifactId: artifact.id,
        rowCount,
      });
    }

    datasets.push({
      alias: item.alias,
      columns: artifact.columns,
      rowCount,
      truncated: isTruncated,
      jsonl: lines.join("\n"),
    });
  }

  if (enforceDataScope && datasource && ctx.runId) {
    const currentRun = findRun(ctx.db, ctx.runId);
    if (currentRun && !currentRun.scopeSnapshot) {
      if (inputSnapshots.length > 0) {
        const departments = [...new Set(inputSnapshots.flatMap((s) => s.departments))];
        const scopedTables = [
          ...new Set(inputSnapshots.flatMap((s) => s.scopedTables ?? [])),
        ];
        const inherited: ScopeSnapshot = {
          v: 1,
          datasourceId: datasource.id,
          departments,
          ...(scopedTables.length > 0 ? { scopedTables } : {}),
          policyHash: inputSnapshots[0]!.policyHash,
        };
        saveRunScopeSnapshot(ctx.db, ctx.runId, JSON.stringify(inherited));
      } else {
        const effectiveDepts =
          ctx.scopeDepartmentOverride?.effectiveIds ?? [...userDepartmentScope(ctx.db, ctx.userId)];
        if (effectiveDepts.length === 0) {
          return {
            ok: false,
            code: "DATA_SCOPE_NOT_VISIBLE",
            message: "当前账号未分配部门，无法在受控数据源会话中执行无输入脚本",
            auditStatus: "rejected",
          };
        }
        const snapshot: ScopeSnapshot = {
          v: 1,
          datasourceId: datasource.id,
          departments: effectiveDepts,
          policyHash: datasourcePolicyHashFrom(ctx.db, datasource.id),
        };
        saveRunScopeSnapshot(ctx.db, ctx.runId, JSON.stringify(snapshot));
      }
    }
  }

  return { ok: true, datasets, rawFiles, truncatedInputs };
}

/**
 * Validate and store `result.jsonl` and `charts/*.png` outputs returned by the sandbox
 * as DataChat result/image artifacts scoped to the current user, conversation, and run.
 */
export async function persistSandboxOutputs(input: {
  ctx: AgentToolContext;
  execResult: SandboxExecuteResult;
  maxOutputRows: number;
  maxImages: number;
  maxImageBytes: number;
}): Promise<PersistOutputsResult> {
  const { ctx, execResult, maxOutputRows, maxImages, maxImageBytes } = input;

  let outputArtifactId: string | undefined;
  let outputColumns: ColumnInfo[] | undefined;
  let outputRowCount: number | undefined;
  let outputTruncated: boolean | undefined;
  let previewRows: unknown[][] | undefined;

  if (typeof execResult.resultJsonl === "string" && execResult.resultJsonl.trim().length > 0) {
    const rawLines = execResult.resultJsonl
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    const parsedObjects: Array<Record<string, unknown> | unknown[]> = [];
    for (const line of rawLines.slice(0, maxOutputRows)) {
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed === null || typeof parsed !== "object") {
          return {
            ok: false,
            code: "INVALID_SCRIPT_OUTPUT",
            message: "output/result.jsonl 每行必须为 JSON 对象或数组",
          };
        }
        parsedObjects.push(parsed as Record<string, unknown> | unknown[]);
      } catch (err) {
        return {
          ok: false,
          code: "INVALID_SCRIPT_OUTPUT",
          message: `output/result.jsonl 包含无效 JSON 行：${errorMessage(err)}`,
        };
      }
    }

    if (parsedObjects.length > 0) {
      outputColumns = normalizeOutputColumns(execResult.columns, parsedObjects);
      outputTruncated = Boolean(execResult.truncated) || rawLines.length > maxOutputRows;
      const writer = ctx.artifacts.openResult({
        userId: ctx.userId,
        conversationId: ctx.conversationId,
        runId: ctx.runId || null,
      });

      const collectedPreview: unknown[][] = [];
      try {
        for (const entry of parsedObjects) {
          const row = Array.isArray(entry)
            ? outputColumns.map((_, idx) => entry[idx] ?? null)
            : outputColumns.map((col) => entry[col.name] ?? null);
          await writer.write(row);
          if (collectedPreview.length < SANDBOX_PREVIEW_ROW_LIMIT) {
            collectedPreview.push(row);
          }
        }
        const meta = await writer.finish({
          columns: outputColumns,
          rowCount: parsedObjects.length,
          truncated: outputTruncated,
        });
        outputArtifactId = meta.id;
        outputRowCount = meta.rowCount;
        outputTruncated = meta.truncated;
        previewRows = collectedPreview;
      } catch (err) {
        await writer.abort().catch(() => undefined);
        return {
          ok: false,
          code: "ARTIFACT_WRITE_ERROR",
          message: `保存脚本输出结果失败：${errorMessage(err)}`,
        };
      }
    }
  }

  const images: PersistedSandboxImage[] = [];
  if (maxImages > 0 && Array.isArray(execResult.images) && execResult.images.length > 0) {
    for (const rawImg of execResult.images.slice(0, maxImages)) {
      if (!rawImg || typeof rawImg.dataBase64 !== "string") continue;
      const pngBuffer = Buffer.from(rawImg.dataBase64, "base64");
      if (pngBuffer.length === 0 || pngBuffer.length > maxImageBytes || !isValidPngBuffer(pngBuffer)) {
        return {
          ok: false,
          code: "INVALID_SCRIPT_OUTPUT",
          message: `图表文件 ${rawImg.filename ?? "image.png"} 不是合法的 PNG 或超出大小限制`,
        };
      }
      const title =
        typeof rawImg.title === "string" && rawImg.title.trim()
          ? rawImg.title.trim().slice(0, 120)
          : typeof rawImg.filename === "string" && rawImg.filename.trim()
            ? rawImg.filename.trim().replace(/\.png$/i, "")
            : `统计图表 ${images.length + 1}`;
      const width =
        typeof rawImg.width === "number" && Number.isInteger(rawImg.width) && rawImg.width > 0
          ? rawImg.width
          : undefined;
      const height =
        typeof rawImg.height === "number" && Number.isInteger(rawImg.height) && rawImg.height > 0
          ? rawImg.height
          : undefined;
      try {
        const meta = await ctx.artifacts.createImage({
          conversationId: ctx.conversationId,
          userId: ctx.userId,
          runId: ctx.runId || null,
          pngBuffer,
          spec: {
            title,
            mimeType: "image/png",
            sizeBytes: pngBuffer.length,
            ...(width !== undefined ? { width } : {}),
            ...(height !== undefined ? { height } : {}),
          },
        });
        images.push({
          artifactId: meta.id,
          title,
          mimeType: "image/png",
          sizeBytes: pngBuffer.length,
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        });
      } catch (err) {
        return {
          ok: false,
          code: "ARTIFACT_WRITE_ERROR",
          message: `保存图表产物失败：${errorMessage(err)}`,
        };
      }
    }
  }

  return {
    ok: true,
    ...(outputArtifactId
      ? {
          artifactId: outputArtifactId,
          columns: outputColumns,
          rowCount: outputRowCount,
          truncated: outputTruncated,
          previewRows,
        }
      : {}),
    images,
  };
}
