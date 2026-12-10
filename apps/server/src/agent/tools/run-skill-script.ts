import { and, eq } from "drizzle-orm";
import { Type, type Static } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { resolveUserAccess } from "../../auth/access.js";
import { findUserById } from "../../db/repositories/users.js";
import { skillFiles } from "../../db/schema.js";
import type { ColumnInfo } from "../../services/artifacts.js";
import { recordAudit, type AuditStatus } from "../../services/audit.js";
import { findApplicableSkill } from "../skills.js";
import { isExecutablePythonScriptPath, normalizeSkillRelPath } from "../skill-archive.js";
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

const runSkillScriptParameters = Type.Object({
  skill: Type.String({
    minLength: 1,
    maxLength: 64,
    description: "当前会话可见的技能名称",
  }),
  script: Type.String({
    minLength: 1,
    maxLength: 240,
    description: "技能内已审核的 Python 脚本相对路径（如 scripts/forecast.py）",
  }),
  inputs: Type.Optional(
    Type.Array(sandboxInputItemSchema, {
      maxItems: SANDBOX_MAX_INPUTS,
      description: `最多 ${SANDBOX_MAX_INPUTS} 个输入数据集（来自当前会话已查询出的 result artifact）`,
    }),
  ),
  params: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: "传给脚本的可选 JSON 参数对象（如 { horizon: 6 }）",
    }),
  ),
});

export type RunSkillScriptParams = Static<typeof runSkillScriptParameters>;

export interface RunSkillScriptDetails {
  skill: string;
  script: string;
  scriptSha256?: string;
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

export function createRunSkillScriptTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof runSkillScriptParameters, RunSkillScriptDetails> {
  return {
    name: "run_skill_script",
    label: "执行技能脚本",
    description:
      "在无网络、无数据库直连的隔离 Python 沙箱中执行技能内已审核的 scripts/*.py 数据后处理脚本。仅可读取当前会话已有的查询结果（result artifact），可产出摘要指标（summary）、新的结果表（artifactId）与统计图表（images），后续可用于 make_chart、create_excel 或 create_report。",
    parameters: runSkillScriptParameters,
    async execute(_toolCallId, params, signal) {
      const skillName = (params.skill ?? "").trim();
      const rawScript = (params.script ?? "").trim();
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
          scriptPath?: string;
          scriptSha256?: string;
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
            action: "skill_script_run",
            sqlText: `skill_script:${skillName}/${extra.scriptPath ?? rawScript}`,
            status,
            ...(extra.rowCount !== undefined ? { rowCount: extra.rowCount } : {}),
            ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
            ...(extra.errorMessage ? { errorMessage: extra.errorMessage } : {}),
            detail: {
              skillName,
              scriptPath: extra.scriptPath ?? rawScript,
              ...(extra.scriptSha256 ? { scriptSha256: extra.scriptSha256 } : {}),
              inputArtifactIds,
              ...(extra.outputArtifactId ? { outputArtifactId: extra.outputArtifactId } : {}),
              ...(extra.imageArtifactIds?.length
                ? { imageArtifactIds: extra.imageArtifactIds }
                : {}),
              ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
            },
          });
        } catch {
          // Audit failure must never mask the tool result.
          return undefined;
        }
      };

      const fail = (
        code: string,
        message: string,
        auditStatus: AuditStatus = "rejected",
        extra: {
          scriptPath?: string;
          scriptSha256?: string;
          durationMs?: number;
          exitCode?: number | null;
          stdout?: string;
          stderr?: string;
        } = {},
      ) => {
        const auditId = writeAudit(auditStatus, { ...extra, errorMessage: `${code}: ${message}` });
        return errorResult<RunSkillScriptDetails>(code, message, {
          skill: skillName,
          script: extra.scriptPath ?? rawScript,
          ...(extra.scriptSha256 ? { scriptSha256: extra.scriptSha256 } : {}),
          inputArtifactIds,
          ...(auditId ? { auditId } : {}),
          status: auditStatus,
          ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
          ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
          ...(extra.stdout ? { stdout: extra.stdout } : {}),
          ...(extra.stderr ? { stderr: extra.stderr } : {}),
          code,
          message,
        });
      };

      if (!ctx.config.skillScriptsEnabled || !ctx.sandboxRunner) {
        return fail("SANDBOX_DISABLED", "系统未启用技能脚本沙箱执行");
      }

      const user = findUserById(ctx.db, ctx.userId);
      if (!user) {
        return fail("FORBIDDEN", "当前账号不存在，无法执行技能脚本");
      }
      const access = resolveUserAccess(ctx.db, user);
      if (!access.permissions.has("skill.use") || !access.permissions.has("skill.script.run")) {
        return fail("FORBIDDEN", "当前账号缺少执行技能脚本权限（skill.script.run）");
      }

      const skill = findApplicableSkill(ctx.db, ctx.datasourceId, skillName);
      if (!skill) {
        return fail("UNKNOWN_SKILL", `技能「${skillName}」不存在、未启用或对当前数据源不可用`);
      }

      let scriptPath: string;
      try {
        scriptPath = normalizeSkillRelPath(rawScript);
      } catch (err) {
        return fail("INVALID_SCRIPT", errorMessage(err));
      }
      if (!isExecutablePythonScriptPath(scriptPath)) {
        return fail(
          "INVALID_SCRIPT",
          "仅允许执行 scripts/ 目录下的 Python（.py）脚本",
          "rejected",
          { scriptPath },
        );
      }

      const scriptRow = ctx.db
        .select()
        .from(skillFiles)
        .where(and(eq(skillFiles.skillId, skill.id), eq(skillFiles.relPath, scriptPath)))
        .get();
      if (!scriptRow) {
        return fail("SCRIPT_NOT_FOUND", `脚本「${scriptPath}」不存在`, "rejected", { scriptPath });
      }
      if (
        scriptRow.isText !== 1 ||
        scriptRow.approvedSha256 === null ||
        scriptRow.approvedSha256 !== scriptRow.sha256
      ) {
        return fail(
          "SCRIPT_NOT_APPROVED",
          `脚本「${scriptPath}」尚未经管理员审核批准或内容已变更，禁止执行`,
          "rejected",
          { scriptPath, scriptSha256: scriptRow.sha256 },
        );
      }

      const scriptParams = params.params ?? {};
      const paramsJson = JSON.stringify(scriptParams);
      if (Buffer.byteLength(paramsJson, "utf8") > SANDBOX_MAX_PARAMS_BYTES) {
        return fail("VALIDATION", "params 参数超过 16 KB 上限", "rejected", {
          scriptPath,
          scriptSha256: scriptRow.sha256,
        });
      }

      const maxInputRows = ctx.config.skillScriptMaxInputRows ?? 50_000;
      const maxOutputRows = ctx.config.skillScriptMaxOutputRows ?? 50_000;
      const maxInputBytes = ctx.config.skillScriptMaxInputBytes ?? 20 * 1024 * 1024;
      const maxOutputBytes = ctx.config.skillScriptMaxOutputBytes ?? 20 * 1024 * 1024;
      const maxImages = ctx.config.codeAnalysisMaxImages ?? 4;
      const maxImageBytes = ctx.config.codeAnalysisMaxImageBytes ?? 2 * 1024 * 1024;
      const timeoutMs = ctx.config.skillScriptTimeoutMs ?? 15_000;

      const prepared = await prepareSandboxInputs({
        ctx,
        isAdmin: access.isAdmin,
        inputItems,
        maxInputRows,
        maxInputBytes,
      });
      if (!prepared.ok) {
        return fail(prepared.code, prepared.message, prepared.auditStatus, {
          scriptPath,
          scriptSha256: scriptRow.sha256,
        });
      }

      const scriptCode = (
        Buffer.isBuffer(scriptRow.content) ? scriptRow.content : Buffer.from(scriptRow.content)
      ).toString("utf8");

      let execResult;
      try {
        execResult = await ctx.sandboxRunner.execute(
          {
            scriptCode,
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
          return fail(err.code, err.message, auditStatus, {
            scriptPath,
            scriptSha256: scriptRow.sha256,
          });
        }
        return fail("SANDBOX_ERROR", errorMessage(err), "error", {
          scriptPath,
          scriptSha256: scriptRow.sha256,
        });
      }

      if (execResult.status === "timeout") {
        return fail(
          "SANDBOX_TIMEOUT",
          execResult.error ?? "脚本执行超时",
          "timeout",
          {
            scriptPath,
            scriptSha256: scriptRow.sha256,
            durationMs: execResult.durationMs,
            exitCode: execResult.exitCode,
            stdout: execResult.stdout,
            stderr: execResult.stderr,
          },
        );
      }

      if (execResult.status !== "ok") {
        return fail(
          "SCRIPT_EXECUTION_ERROR",
          execResult.error ?? "脚本执行失败",
          "error",
          {
            scriptPath,
            scriptSha256: scriptRow.sha256,
            durationMs: execResult.durationMs,
            exitCode: execResult.exitCode,
            stdout: execResult.stdout,
            stderr: execResult.stderr,
          },
        );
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
          scriptPath,
          scriptSha256: scriptRow.sha256,
          durationMs: execResult.durationMs,
          exitCode: execResult.exitCode,
          stdout: execResult.stdout,
          stderr: execResult.stderr,
        });
      }

      const imageArtifactIds = persisted.images.map((img) => img.artifactId);
      const auditId = writeAudit("ok", {
        scriptPath,
        scriptSha256: scriptRow.sha256,
        ...(persisted.artifactId ? { outputArtifactId: persisted.artifactId } : {}),
        ...(imageArtifactIds.length > 0 ? { imageArtifactIds } : {}),
        ...(persisted.rowCount !== undefined ? { rowCount: persisted.rowCount } : {}),
        durationMs: execResult.durationMs,
        exitCode: execResult.exitCode,
      });

      const truncatedWarning = buildTruncatedInputWarning(prepared.truncatedInputs);
      const payload: Record<string, unknown> = {
        ok: true,
        skill: skillName,
        script: scriptPath,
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

      const details: RunSkillScriptDetails = {
        skill: skillName,
        script: scriptPath,
        scriptSha256: scriptRow.sha256,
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
