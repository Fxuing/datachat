import { Type, type Static } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { resolveUserAccess } from "../../auth/access.js";
import { findUserById } from "../../db/repositories/users.js";
import type { ColumnInfo } from "../../services/artifacts.js";
import { recordAudit, type AuditStatus } from "../../services/audit.js";
import { SandboxError } from "../skill-sandbox.js";
import {
  errorMessage,
  errorResult,
  safeJsonStringify,
  textResult,
  type AgentToolContext,
} from "./context.js";
import {
  buildTruncatedInputWarning,
  persistSandboxOutputs,
  prepareSandboxInputs,
  SANDBOX_MAX_INPUTS,
  SANDBOX_MAX_PARAMS_BYTES,
  sandboxInputItemSchema,
  type PersistedSandboxImage,
} from "./sandbox-shared.js";

const MAX_CODE_CHARS = 32 * 1024;

const pythonAnalyzeParameters = Type.Object({
  title: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 120,
      description: "本次 Python 代码分析的简短标题（用于执行过程与审计展示，如：客单价显著性检验与分布分析）",
    }),
  ),
  code: Type.String({
    minLength: 1,
    maxLength: MAX_CODE_CHARS,
    description:
      "要执行的 Python 3 代码（内置 numpy、pandas、scipy、statsmodels、scikit-learn、matplotlib、openpyxl、xlrd）。输入数据集在 os.environ['DC_INPUT_DIR']/<alias>.jsonl，原始上传 Excel/CSV 文件在 os.environ['DC_INPUT_DIR']/<alias>.<ext>（以及 manifest.json 中的 inputs/files）；可选汇总 JSON 写入 DC_OUTPUT_DIR/summary.json，派生结果表写入 DC_OUTPUT_DIR/columns.json 与 result.jsonl，静态统计图写入 DC_CHARTS_DIR/*.png（可选 charts/manifest.json 指定标题）。",
  }),
  inputs: Type.Optional(
    Type.Array(sandboxInputItemSchema, {
      maxItems: SANDBOX_MAX_INPUTS,
      description: `最多 ${SANDBOX_MAX_INPUTS} 个输入数据集或原始文件（来自当前会话 result artifact、附件表格或 fileId 原始 Excel/CSV）`,
    }),
  ),
  params: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: "传给代码的可选 JSON 参数对象，通过 DC_PARAMS_JSON 或 manifest.json 读取",
    }),
  ),
});

export type PythonAnalyzeParams = Static<typeof pythonAnalyzeParameters>;

export interface PythonAnalyzeDetails {
  title?: string;
  codeText: string;
  inputArtifactIds: string[];
  auditId?: string;
  status?: AuditStatus;
  artifactId?: string;
  columns?: ColumnInfo[];
  rowCount?: number;
  truncated?: boolean;
  images?: PersistedSandboxImage[];
  summary?: unknown;
  durationMs?: number;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  code?: string;
  message?: string;
}

export function createPythonAnalyzeTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof pythonAnalyzeParameters, PythonAnalyzeDetails> {
  return {
    name: "python_analyze",
    label: "执行代码分析",
    description:
      "在无网络、无数据库直连的隔离 Python 沙箱中执行一次性统计、复杂报表清洗与算法分析代码（可用 numpy、pandas、scipy、statsmodels、scikit-learn、matplotlib、openpyxl、xlrd）。可读取当前会话的 result artifact、附件提取表格或通过 fileId 直接挂载原始上传 Excel/CSV 文件（不可直接访问数据库）。严格遵循分工边界：标准二维表或常规筛选、排序、Top-N、COUNT/SUM/AVG/MIN/MAX、简单 GROUP BY 仍由 db_query 在数据库内完成，普通柱/折/饼图由 make_chart 生成，禁止基于 truncated: true 的截断样本算全量总计；优先用于复杂/不规则 Excel（多级复合表头、跨行跨列合并、交叉表、小计合计剔除、多区域拆分、隐藏表、未缓存公式）清洗与建模，以及假设检验/p 值、精确分位数、相关性与回归拟合、分布检验、同期群矩阵、异常检测、趋势预测、多查询联算和箱线图/热力图等统计静图（[[image:<id>]]）。",
    parameters: pythonAnalyzeParameters,
    async execute(_toolCallId, params, signal) {
      const title = params.title?.trim() || undefined;
      const codeText = (params.code ?? "").trim();
      const inputItems = params.inputs ?? [];
      const inputArtifactIds = inputItems
        .map(
          (item) =>
            item.artifactId ??
            (item.fileId
              ? `file:${item.fileId}`
              : item.attachmentId
                ? `${item.attachmentId}:${item.tableId ?? "table_1"}`
                : ""),
        )
        .filter(Boolean);

      const writeAudit = (
        status: AuditStatus,
        extra: {
          outputArtifactId?: string;
          imageArtifactIds?: string[];
          rowCount?: number;
          durationMs?: number;
          exitCode?: number | null;
          errorMessage?: string;
        } = {},
      ): string | undefined => {
        try {
          return recordAudit(ctx.db, {
            runId: ctx.runId || null,
            conversationId: ctx.conversationId,
            userId: ctx.userId,
            datasourceId: ctx.datasourceId,
            action: "code_analysis_run",
            sqlText: codeText,
            status,
            ...(extra.rowCount !== undefined ? { rowCount: extra.rowCount } : {}),
            ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
            ...(extra.errorMessage ? { errorMessage: extra.errorMessage } : {}),
            detail: {
              ...(title ? { title } : {}),
              inputArtifactIds,
              ...(extra.outputArtifactId ? { outputArtifactId: extra.outputArtifactId } : {}),
              ...(extra.imageArtifactIds?.length
                ? { imageArtifactIds: extra.imageArtifactIds }
                : {}),
              ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
            },
          });
        } catch {
          return undefined;
        }
      };

      const fail = (
        errorCode: string,
        message: string,
        auditStatus: AuditStatus = "rejected",
        extra: {
          durationMs?: number;
          exitCode?: number | null;
          stdout?: string;
          stderr?: string;
        } = {},
      ) => {
        const auditId = writeAudit(auditStatus, {
          ...extra,
          errorMessage: `${errorCode}: ${message}`,
        });
        return errorResult<PythonAnalyzeDetails>(errorCode, message, {
          ...(title ? { title } : {}),
          codeText,
          inputArtifactIds,
          ...(auditId ? { auditId } : {}),
          status: auditStatus,
          ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
          ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
          ...(extra.stdout ? { stdout: extra.stdout } : {}),
          ...(extra.stderr ? { stderr: extra.stderr } : {}),
          code: errorCode,
          message,
        });
      };

      if (!ctx.config.codeAnalysisEnabled || !ctx.sandboxRunner) {
        return fail("CODE_ANALYSIS_DISABLED", "系统未启用 Python 代码分析沙箱");
      }

      const user = findUserById(ctx.db, ctx.userId);
      if (!user) {
        return fail("FORBIDDEN", "当前账号不存在，无法执行代码分析");
      }
      const access = resolveUserAccess(ctx.db, user);
      if (!access.permissions.has("analysis.code.run")) {
        return fail("FORBIDDEN", "当前账号缺少执行代码分析权限（analysis.code.run）");
      }

      if (!codeText) {
        return fail("VALIDATION", "code 不能为空");
      }
      if (codeText.length > MAX_CODE_CHARS) {
        return fail("VALIDATION", `code 长度超过 ${MAX_CODE_CHARS} 字符上限`);
      }

      const scriptParams = params.params ?? {};
      const paramsJson = JSON.stringify(scriptParams);
      if (Buffer.byteLength(paramsJson, "utf8") > SANDBOX_MAX_PARAMS_BYTES) {
        return fail("VALIDATION", "params 参数超过 16 KB 上限");
      }

      const maxInputRows = ctx.config.skillScriptMaxInputRows ?? 50_000;
      const maxOutputRows = ctx.config.skillScriptMaxOutputRows ?? 50_000;
      const maxInputBytes = ctx.config.skillScriptMaxInputBytes ?? 20 * 1024 * 1024;
      const maxOutputBytes = ctx.config.skillScriptMaxOutputBytes ?? 20 * 1024 * 1024;
      const maxImages = ctx.config.codeAnalysisMaxImages ?? 4;
      const maxImageBytes = ctx.config.codeAnalysisMaxImageBytes ?? 2 * 1024 * 1024;
      const timeoutMs = ctx.config.codeAnalysisTimeoutMs ?? 20_000;

      const prepared = await prepareSandboxInputs({
        ctx,
        isAdmin: access.isAdmin,
        inputItems,
        maxInputRows,
        maxInputBytes,
      });
      if (!prepared.ok) {
        return fail(prepared.code, prepared.message, prepared.auditStatus);
      }

      let execResult;
      try {
        execResult = await ctx.sandboxRunner.execute(
          {
            scriptCode: codeText,
            inputs: prepared.datasets,
            ...(prepared.rawFiles.length > 0 ? { rawFiles: prepared.rawFiles } : {}),
            params: scriptParams,
            timeoutMs,
            maxOutputBytes,
            maxOutputRows,
            maxImages,
            maxImageBytes,
          },
          signal,
        );
      } catch (err) {
        if (err instanceof SandboxError) {
          const auditStatus: AuditStatus =
            err.code === "SANDBOX_TIMEOUT" ? "timeout" : "error";
          return fail(err.code, err.message, auditStatus);
        }
        return fail("SANDBOX_ERROR", errorMessage(err), "error");
      }

      if (execResult.status === "timeout") {
        return fail("SANDBOX_TIMEOUT", execResult.error ?? "代码分析执行超时", "timeout", {
          durationMs: execResult.durationMs,
          exitCode: execResult.exitCode,
          stdout: execResult.stdout,
          stderr: execResult.stderr,
        });
      }

      if (execResult.status !== "ok") {
        return fail("CODE_EXECUTION_ERROR", execResult.error ?? "代码分析执行失败", "error", {
          durationMs: execResult.durationMs,
          exitCode: execResult.exitCode,
          stdout: execResult.stdout,
          stderr: execResult.stderr,
        });
      }

      const persisted = await persistSandboxOutputs({
        ctx,
        execResult,
        maxOutputRows,
        maxImages,
        maxImageBytes,
      });
      if (!persisted.ok) {
        return fail(persisted.code, persisted.message, "error", {
          durationMs: execResult.durationMs,
          exitCode: execResult.exitCode,
          stdout: execResult.stdout,
          stderr: execResult.stderr,
        });
      }

      const imageArtifactIds = persisted.images.map((img) => img.artifactId);
      const auditId = writeAudit("ok", {
        ...(persisted.artifactId ? { outputArtifactId: persisted.artifactId } : {}),
        ...(imageArtifactIds.length > 0 ? { imageArtifactIds } : {}),
        ...(persisted.rowCount !== undefined ? { rowCount: persisted.rowCount } : {}),
        durationMs: execResult.durationMs,
        exitCode: execResult.exitCode,
      });

      const truncatedWarning = buildTruncatedInputWarning(prepared.truncatedInputs);
      const payload: Record<string, unknown> = {
        ok: true,
        ...(title ? { title } : {}),
        durationMs: execResult.durationMs,
        ...(truncatedWarning
          ? {
              truncatedInputs: prepared.truncatedInputs,
              warnings: [truncatedWarning],
            }
          : {}),
        ...(execResult.summary !== undefined ? { summary: execResult.summary } : {}),
        ...(persisted.artifactId
          ? {
              artifactId: persisted.artifactId,
              columns: persisted.columns,
              rowCount: persisted.rowCount,
              truncated: persisted.truncated,
              previewRows: persisted.previewRows,
            }
          : {}),
        ...(persisted.images.length > 0
          ? {
              images: persisted.images.map((img) => ({
                ...img,
                placeholder: `[[image:${img.artifactId}]]`,
              })),
            }
          : {}),
        ...(execResult.stdout ? { stdout: execResult.stdout } : {}),
      };

      const details: PythonAnalyzeDetails = {
        ...(title ? { title } : {}),
        codeText,
        inputArtifactIds,
        ...(auditId ? { auditId } : {}),
        status: "ok",
        ...(persisted.artifactId ? { artifactId: persisted.artifactId } : {}),
        ...(persisted.columns ? { columns: persisted.columns } : {}),
        ...(persisted.rowCount !== undefined ? { rowCount: persisted.rowCount } : {}),
        ...(persisted.truncated !== undefined ? { truncated: persisted.truncated } : {}),
        ...(persisted.images.length > 0 ? { images: persisted.images } : {}),
        ...(execResult.summary !== undefined ? { summary: execResult.summary } : {}),
        durationMs: execResult.durationMs,
        exitCode: execResult.exitCode,
        ...(execResult.stdout ? { stdout: execResult.stdout } : {}),
        ...(execResult.stderr ? { stderr: execResult.stderr } : {}),
      };

      return textResult(safeJsonStringify(payload), details);
    },
  };
}
