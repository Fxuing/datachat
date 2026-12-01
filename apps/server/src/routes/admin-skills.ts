import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Db } from "../db/client.js";
import { datasources, skillFiles, skills } from "../db/schema.js";
import { seedSkills } from "../agent/skills.js";
import {
  SKILL_MAX_CONTENT_LENGTH,
  SKILL_MAX_DESCRIPTION_LENGTH,
  SKILL_MAX_EXTRACTED_BYTES,
  SKILL_MAX_FILES,
  SKILL_MAX_TEXT_EDIT_BYTES,
  SKILL_MAX_UPLOAD_BYTES,
  SKILL_NAME_PATTERN,
  SkillArchiveError,
  isExecutablePythonScriptPath,
  isScriptRelPath,
  normalizeSkillRelPath,
  parseSkillArchive,
  sha256Hex,
} from "../agent/skill-archive.js";
import { safeRecordAuditEvent } from "../services/audit.js";

export interface AdminSkillRouteOptions {
  db: Db;
  /** Repo-level agent assets; the seed endpoint re-imports `<agentDir>/skills`. */
  agentDir: string;
}

const skillInputSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(SKILL_NAME_PATTERN, "名称需为 2-64 位小写字母、数字或短横线，且以字母或数字开头"),
  description: z
    .string()
    .trim()
    .min(1, "描述不能为空")
    .max(SKILL_MAX_DESCRIPTION_LENGTH, `描述最多 ${SKILL_MAX_DESCRIPTION_LENGTH} 个字符`),
  content: z
    .string()
    .min(1, "内容不能为空")
    .max(SKILL_MAX_CONTENT_LENGTH, `内容最多 ${SKILL_MAX_CONTENT_LENGTH} 个字符`),
  scope: z.enum(["global", "datasource"]),
  datasourceId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
});

const createSkillSchema = skillInputSchema;
const updateSkillSchema = skillInputSchema.partial();
const idParamsSchema = z.object({ id: z.string().min(1) });
const fileQuerySchema = z.object({ path: z.string().min(1, "文件路径不能为空") });
const upsertFileBodySchema = z.object({
  path: z.string().min(1, "文件路径不能为空"),
  content: z.string(),
});
const approveScriptBodySchema = z.object({
  path: z.string().min(1, "文件路径不能为空"),
  sha256: z.string().min(1, "缺少脚本 sha256 校验值"),
});
const revokeScriptBodySchema = z.object({
  path: z.string().min(1, "文件路径不能为空"),
});

class SkillContentError extends Error {}

/**
 * Skills are stored as full `SKILL.md` documents: validate/parse the incoming
 * frontmatter and rewrite it with the canonical name/description so renaming a
 * skill cannot leave a stale runtime name behind. Bare bodies are accepted and
 * get a frontmatter block prepended (seeded built-ins are stored as bodies).
 */
export function normalizeSkillContent(raw: string, name: string, description: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  let body = normalized;
  if (normalized.startsWith("---")) {
    if (!normalized.slice(3).includes("\n---")) {
      throw new SkillContentError("内容 frontmatter 缺少结束分隔符 ---");
    }
    try {
      body = parseFrontmatter(normalized).body;
    } catch {
      throw new SkillContentError("内容 frontmatter 不是合法 YAML");
    }
  }
  const content = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(
    description,
  )}\n---\n\n${body.trim()}\n`;
  if (content.length > SKILL_MAX_CONTENT_LENGTH) {
    throw new SkillContentError(`内容（含 frontmatter）最多 ${SKILL_MAX_CONTENT_LENGTH} 个字符`);
  }
  return content;
}

type SkillRow = typeof skills.$inferSelect;

export interface SkillFileMeta {
  path: string;
  sizeBytes: number;
  isText: boolean;
  isScript: boolean;
  executable: boolean;
  approved: boolean;
  approvedBy: string | null;
  approvedAt: number | null;
  sha256: string;
  updatedAt: number;
}

interface SkillView {
  id: string;
  name: string;
  description: string;
  scope: "global" | "datasource";
  datasourceId: string | null;
  enabled: boolean;
  updatedAt: number;
  fileCount: number;
  scriptCount: number;
  approvedScriptCount: number;
}

function isFileRowApproved(row: {
  relPath: string;
  isText: number;
  sha256: string;
  approvedSha256: string | null;
}): boolean {
  return (
    row.isText === 1 &&
    isExecutablePythonScriptPath(row.relPath) &&
    row.approvedSha256 !== null &&
    row.approvedSha256 === row.sha256
  );
}

function toSkillFileMeta(row: {
  relPath: string;
  sizeBytes: number;
  isText: number;
  sha256: string;
  approvedSha256: string | null;
  approvedBy: string | null;
  approvedAt: number | null;
  updatedAt: number;
}): SkillFileMeta {
  const approved = isFileRowApproved(row);
  return {
    path: row.relPath,
    sizeBytes: row.sizeBytes,
    isText: row.isText === 1,
    isScript: isScriptRelPath(row.relPath),
    executable: isExecutablePythonScriptPath(row.relPath) && row.isText === 1,
    approved,
    approvedBy: approved ? row.approvedBy : null,
    approvedAt: approved ? row.approvedAt : null,
    sha256: row.sha256,
    updatedAt: row.updatedAt,
  };
}

function listSkillFilesMeta(db: Db, skillId: string): SkillFileMeta[] {
  const rows = db
    .select({
      relPath: skillFiles.relPath,
      sizeBytes: skillFiles.sizeBytes,
      isText: skillFiles.isText,
      sha256: skillFiles.sha256,
      approvedSha256: skillFiles.approvedSha256,
      approvedBy: skillFiles.approvedBy,
      approvedAt: skillFiles.approvedAt,
      updatedAt: skillFiles.updatedAt,
    })
    .from(skillFiles)
    .where(eq(skillFiles.skillId, skillId))
    .orderBy(asc(skillFiles.relPath))
    .all();

  return rows.map(toSkillFileMeta);
}

function toSkillView(
  row: SkillRow,
  counts: { fileCount: number; scriptCount: number; approvedScriptCount: number },
): SkillView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    scope: row.scope,
    datasourceId: row.datasourceId,
    enabled: row.enabled === 1,
    updatedAt: row.updatedAt,
    fileCount: counts.fileCount,
    scriptCount: counts.scriptCount,
    approvedScriptCount: counts.approvedScriptCount,
  };
}

function toDetailView(
  db: Db,
  row: SkillRow,
): SkillView & { content: string; createdAt: number; files: SkillFileMeta[]; contentInvalid?: boolean } {
  const files = listSkillFilesMeta(db, row.id);
  const counts = {
    fileCount: files.length,
    scriptCount: files.filter((file) => file.isScript).length,
    approvedScriptCount: files.filter((file) => file.approved).length,
  };
  try {
    return {
      ...toSkillView(row, counts),
      content: normalizeSkillContent(row.content, row.name, row.description),
      createdAt: row.createdAt,
      files,
    };
  } catch (error) {
    if (!(error instanceof SkillContentError)) throw error;
    // Stored rows can predate validation (or be edited directly); keep the editor
    // usable by returning the raw document instead of failing the whole request.
    return {
      ...toSkillView(row, counts),
      content: row.content,
      createdAt: row.createdAt,
      files,
      contentInvalid: true,
    };
  }
}

function findSkill(db: Db, id: string): SkillRow | undefined {
  return db.select().from(skills).where(eq(skills.id, id)).get();
}

function datasourceExists(db: Db, id: string): boolean {
  return Boolean(db.select({ id: datasources.id }).from(datasources).where(eq(datasources.id, id)).get());
}

/** `name` is unique within a scope+datasource pair; a datasource may override a global name. */
function findDuplicateSkill(
  db: Db,
  input: { name: string; scope: "global" | "datasource"; datasourceId: string | null },
  excludeId?: string,
): SkillRow | undefined {
  const rows = db
    .select()
    .from(skills)
    .where(
      and(
        eq(skills.name, input.name),
        eq(skills.scope, input.scope),
        input.scope === "global" ? isNull(skills.datasourceId) : eq(skills.datasourceId, input.datasourceId as string),
      ),
    )
    .all();
  return rows.find((row) => row.id !== excludeId);
}

function validationError(details: unknown): { error: { code: string; message: string; details: unknown } } {
  return { error: { code: "VALIDATION", message: "参数不合法", details } };
}

function sendArchiveError(reply: FastifyReply, err: unknown) {
  if (err instanceof SkillArchiveError) {
    return reply.code(err.statusCode).send({
      error: {
        code: err.code,
        message: err.message,
      },
    });
  }
  const code = (err as { code?: string })?.code;
  if (code === "FST_REQ_FILE_TOO_LARGE" || code === "FST_FILES_LIMIT") {
    return reply.code(413).send({
      error: {
        code: "ARCHIVE_TOO_LARGE",
        message: "技能包大小不能超过 5 MB",
      },
    });
  }
  throw err;
}

interface MultipartSkillPayload {
  fileBuffer: Buffer | null;
  fileName: string;
  fields: Record<string, string>;
}

async function readMultipartSkillRequest(request: FastifyRequest): Promise<MultipartSkillPayload> {
  let fileBuffer: Buffer | null = null;
  let fileName = "";
  const fields: Record<string, string> = {};

  for await (const part of request.parts()) {
    if (part.type === "field") {
      if (typeof part.value === "string") {
        fields[part.fieldname] = part.value;
      }
      continue;
    }
    if (part.fieldname !== "file" && fileBuffer !== null) {
      part.file.resume();
      continue;
    }
    if (fileBuffer !== null) {
      part.file.resume();
      continue;
    }
    fileName = part.filename || "skill.zip";
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of part.file) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > SKILL_MAX_UPLOAD_BYTES) {
        part.file.resume();
        throw new SkillArchiveError("ARCHIVE_TOO_LARGE", "技能包大小不能超过 5 MB", 413);
      }
      chunks.push(buf);
    }
    if (part.file.truncated) {
      throw new SkillArchiveError("ARCHIVE_TOO_LARGE", "技能包大小不能超过 5 MB", 413);
    }
    fileBuffer = Buffer.concat(chunks);
  }

  return { fileBuffer, fileName, fields };
}

export async function adminSkillRoutes(
  app: FastifyInstance,
  opts: AdminSkillRouteOptions,
): Promise<void> {
  const { db, agentDir } = opts;

  const audit = (request: FastifyRequest, detail: Record<string, unknown>) => {
    safeRecordAuditEvent(db, {
      actorUserId: request.authUser?.id ?? request.user?.sub ?? null,
      action: "skill_change",
      ip: request.ip,
      detail,
    });
  };

  app.get("/api/admin/skills", { preHandler: app.requirePermission("admin.skills") }, async () => {
    const rows = db.select().from(skills).orderBy(asc(skills.name)).all();
    const fileRows = db
      .select({
        skillId: skillFiles.skillId,
        relPath: skillFiles.relPath,
        isText: skillFiles.isText,
        sha256: skillFiles.sha256,
        approvedSha256: skillFiles.approvedSha256,
      })
      .from(skillFiles)
      .all();

    const countBySkillId = new Map<
      string,
      { fileCount: number; scriptCount: number; approvedScriptCount: number }
    >();
    for (const fileRow of fileRows) {
      const current = countBySkillId.get(fileRow.skillId) ?? {
        fileCount: 0,
        scriptCount: 0,
        approvedScriptCount: 0,
      };
      current.fileCount += 1;
      if (isScriptRelPath(fileRow.relPath)) current.scriptCount += 1;
      if (isFileRowApproved(fileRow)) current.approvedScriptCount += 1;
      countBySkillId.set(fileRow.skillId, current);
    }

    return {
      skills: rows.map((row) =>
        toSkillView(
          row,
          countBySkillId.get(row.id) ?? {
            fileCount: 0,
            scriptCount: 0,
            approvedScriptCount: 0,
          },
        ),
      ),
    };
  });

  app.get("/api/admin/skills/:id", { preHandler: app.requirePermission("admin.skills") }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
    const row = findSkill(db, params.data.id);
    if (!row) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
    return { skill: toDetailView(db, row) };
  });

  app.post("/api/admin/skills", { preHandler: app.requirePermission("admin.skills") }, async (request, reply) => {
    const parsed = createSkillSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(validationError(parsed.error.flatten()));
    const input = parsed.data;
    const datasourceId = input.scope === "global" ? null : (input.datasourceId ?? null);

    if (input.scope === "global" && input.datasourceId != null) {
      return reply
        .code(400)
        .send(validationError({ fieldErrors: { datasourceId: ["全局技能不能指定数据源"] }, formErrors: [] }));
    }
    if (input.scope === "datasource" && !datasourceId) {
      return reply
        .code(400)
        .send(
          validationError({ fieldErrors: { datasourceId: ["数据源技能必须选择数据源"] }, formErrors: [] }),
        );
    }
    if (datasourceId && !datasourceExists(db, datasourceId)) {
      return reply
        .code(400)
        .send(validationError({ fieldErrors: { datasourceId: ["数据源不存在"] }, formErrors: [] }));
    }
    if (findDuplicateSkill(db, { name: input.name, scope: input.scope, datasourceId })) {
      return reply.code(409).send({ error: { code: "CONFLICT", message: "同一范围内技能名称已存在" } });
    }

    let content: string;
    try {
      content = normalizeSkillContent(input.content, input.name, input.description);
    } catch (error) {
      if (error instanceof SkillContentError) {
        return reply
          .code(400)
          .send(validationError({ fieldErrors: { content: [error.message] }, formErrors: [] }));
      }
      throw error;
    }

    const now = Date.now();
    const row: SkillRow = {
      id: randomUUID(),
      scope: input.scope,
      datasourceId,
      name: input.name,
      description: input.description,
      content,
      enabled: input.enabled === false ? 0 : 1,
      updatedBy: request.user!.sub,
      createdAt: now,
      updatedAt: now,
    };
    db.insert(skills).values(row).run();
    audit(request, { name: row.name, scope: row.scope, enabled: row.enabled === 1 });
    return reply.code(201).send({ skill: toDetailView(db, row) });
  });

  app.patch("/api/admin/skills/:id", { preHandler: app.requirePermission("admin.skills") }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    const parsed = updateSkillSchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply
        .code(400)
        .send(validationError(parsed.success ? {} : parsed.error.flatten()));
    }
    const row = findSkill(db, params.data.id);
    if (!row) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });

    const input = parsed.data;
    const nextScope = input.scope ?? row.scope;
    const nextName = input.name ?? row.name;
    const nextDescription = input.description ?? row.description;
    let nextDatasourceId =
      input.datasourceId !== undefined ? input.datasourceId : row.datasourceId;

    if (nextScope === "global") {
      if (nextDatasourceId != null) {
        return reply
          .code(400)
          .send(
            validationError({
              fieldErrors: { datasourceId: ["全局技能不能指定数据源"] },
              formErrors: [],
            }),
          );
      }
      nextDatasourceId = null;
    } else if (!nextDatasourceId) {
      return reply
        .code(400)
        .send(
          validationError({
            fieldErrors: { datasourceId: ["数据源技能必须选择数据源"] },
            formErrors: [],
          }),
        );
    } else if (!datasourceExists(db, nextDatasourceId)) {
      return reply
        .code(400)
        .send(validationError({ fieldErrors: { datasourceId: ["数据源不存在"] }, formErrors: [] }));
    }

    if (
      findDuplicateSkill(
        db,
        { name: nextName, scope: nextScope, datasourceId: nextDatasourceId },
        row.id,
      )
    ) {
      return reply.code(409).send({ error: { code: "CONFLICT", message: "同一范围内技能名称已存在" } });
    }

    let content: string;
    try {
      content = normalizeSkillContent(input.content ?? row.content, nextName, nextDescription);
    } catch (error) {
      if (error instanceof SkillContentError) {
        return reply
          .code(400)
          .send(validationError({ fieldErrors: { content: [error.message] }, formErrors: [] }));
      }
      throw error;
    }

    const updated: SkillRow = {
      ...row,
      scope: nextScope,
      datasourceId: nextDatasourceId,
      name: nextName,
      description: nextDescription,
      content,
      enabled: input.enabled === undefined ? row.enabled : input.enabled ? 1 : 0,
      updatedBy: request.user!.sub,
      updatedAt: Date.now(),
    };
    db.update(skills)
      .set({
        scope: updated.scope,
        datasourceId: updated.datasourceId,
        name: updated.name,
        description: updated.description,
        content: updated.content,
        enabled: updated.enabled,
        updatedBy: updated.updatedBy,
        updatedAt: updated.updatedAt,
      })
      .where(eq(skills.id, row.id))
      .run();
    audit(request, { name: updated.name, scope: updated.scope, enabled: updated.enabled === 1 });
    return { skill: toDetailView(db, updated) };
  });

  app.delete("/api/admin/skills/:id", { preHandler: app.requirePermission("admin.skills") }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
    const row = findSkill(db, params.data.id);
    if (!row) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
    db.delete(skills).where(eq(skills.id, row.id)).run();
    audit(request, { name: row.name, scope: row.scope, enabled: row.enabled === 1 });
    return { ok: true };
  });

  app.post("/api/admin/skills/seed", { preHandler: app.requirePermission("admin.skills") }, async (request) => {
    const result = seedSkills(db, agentDir);
    audit(request, { mode: "seed", imported: result.imported, skipped: result.skipped });
    return result;
  });

  app.post(
    "/api/admin/skills/import/preview",
    { preHandler: app.requirePermission("admin.skills") },
    async (request, reply) => {
      if (!request.isMultipart()) {
        return reply.code(400).send({
          error: { code: "INVALID_REQUEST", message: "请使用 multipart/form-data 上传技能包" },
        });
      }

      try {
        const { fileBuffer, fileName } = await readMultipartSkillRequest(request);
        if (!fileBuffer) {
          return reply.code(400).send({
            error: { code: "MISSING_FILE", message: "请选择要上传的技能包文件（.zip / .skill）" },
          });
        }

        const pkg = parseSkillArchive(fileBuffer, fileName);
        const existingConflicts = pkg.suggestedName
          ? db
              .select({
                id: skills.id,
                scope: skills.scope,
                datasourceId: skills.datasourceId,
              })
              .from(skills)
              .where(eq(skills.name, pkg.suggestedName))
              .all()
          : [];

        const PREVIEW_FILE_MAX_CHARS = 32_768;
        const PREVIEW_TOTAL_MAX_CHARS = 256 * 1024;
        let remainingBudget = PREVIEW_TOTAL_MAX_CHARS;

        return {
          preview: {
            name: pkg.suggestedName,
            nameValid: pkg.nameValid,
            description: pkg.description,
            content: pkg.rawSkillMd,
            skillMdLength: pkg.skillMdLength,
            fileCount: pkg.files.length,
            scriptCount: pkg.scriptCount,
            totalBytes: pkg.totalBytes,
            files: pkg.files.map((file) => {
              let previewContent: string | null = null;
              let previewTruncated = false;
              if (file.isText && remainingBudget > 0) {
                const rawText = file.content.toString("utf8");
                const cap = Math.min(PREVIEW_FILE_MAX_CHARS, remainingBudget);
                if (rawText.length > cap) {
                  previewContent = rawText.slice(0, cap);
                  previewTruncated = true;
                  remainingBudget = Math.max(0, remainingBudget - cap);
                } else {
                  previewContent = rawText;
                  remainingBudget -= rawText.length;
                }
              }
              return {
                path: file.relPath,
                sizeBytes: file.sizeBytes,
                isText: file.isText,
                isScript: file.isScript,
                sha256: file.sha256,
                previewContent,
                previewTruncated,
              };
            }),
            warnings: pkg.warnings,
            existingConflicts,
          },
        };
      } catch (err) {
        return sendArchiveError(reply, err);
      }
    },
  );

  app.post(
    "/api/admin/skills/import",
    { preHandler: app.requirePermission("admin.skills") },
    async (request, reply) => {
      if (!request.isMultipart()) {
        return reply.code(400).send({
          error: { code: "INVALID_REQUEST", message: "请使用 multipart/form-data 上传技能包" },
        });
      }

      try {
        const { fileBuffer, fileName, fields } = await readMultipartSkillRequest(request);
        if (!fileBuffer) {
          return reply.code(400).send({
            error: { code: "MISSING_FILE", message: "请选择要上传的技能包文件（.zip / .skill）" },
          });
        }

        const pkg = parseSkillArchive(fileBuffer, fileName);

        const rawScope = fields.scope?.trim() || "global";
        if (rawScope !== "global" && rawScope !== "datasource") {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { scope: ["范围必须为 global 或 datasource"] }, formErrors: [] }));
        }
        const scope: "global" | "datasource" = rawScope;
        const rawDatasourceId = fields.datasourceId?.trim() || "";
        const datasourceId = scope === "global" ? null : rawDatasourceId || null;

        if (scope === "global" && rawDatasourceId) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { datasourceId: ["全局技能不能指定数据源"] }, formErrors: [] }));
        }
        if (scope === "datasource" && !datasourceId) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { datasourceId: ["数据源技能必须选择数据源"] }, formErrors: [] }));
        }
        if (datasourceId && !datasourceExists(db, datasourceId)) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { datasourceId: ["数据源不存在"] }, formErrors: [] }));
        }

        const name = (fields.name?.trim() || pkg.suggestedName).trim();
        if (!SKILL_NAME_PATTERN.test(name)) {
          return reply.code(400).send(
            validationError({
              fieldErrors: { name: ["名称需为 2-64 位小写字母、数字或短横线，且以字母或数字开头"] },
              formErrors: [],
            }),
          );
        }

        const description = (fields.description?.trim() || pkg.description).trim();
        if (!description) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { description: ["描述不能为空"] }, formErrors: [] }));
        }
        if (description.length > SKILL_MAX_DESCRIPTION_LENGTH) {
          return reply.code(400).send(
            validationError({
              fieldErrors: { description: [`描述最多 ${SKILL_MAX_DESCRIPTION_LENGTH} 个字符`] },
              formErrors: [],
            }),
          );
        }

        const enabled = fields.enabled === "false" || fields.enabled === "0" ? false : true;
        const replace = fields.replace === "true" || fields.replace === "1";

        let normalizedContent: string;
        try {
          normalizedContent = normalizeSkillContent(pkg.rawSkillMd, name, description);
        } catch (error) {
          if (error instanceof SkillContentError) {
            return reply
              .code(400)
              .send(validationError({ fieldErrors: { content: [error.message] }, formErrors: [] }));
          }
          throw error;
        }

        const existing = findDuplicateSkill(db, { name, scope, datasourceId });
        if (existing && !replace) {
          return reply.code(409).send({
            error: {
              code: "SKILL_ALREADY_EXISTS",
              message: "同一范围内已存在同名技能，勾选覆盖可替换整个技能包",
            },
          });
        }

        const now = Date.now();
        const actorId = request.user!.sub;

        if (existing) {
          const updated: SkillRow = {
            ...existing,
            scope,
            datasourceId,
            name,
            description,
            content: normalizedContent,
            enabled: enabled ? 1 : 0,
            updatedBy: actorId,
            updatedAt: now,
          };

          db.transaction((tx) => {
            tx.update(skills)
              .set({
                scope: updated.scope,
                datasourceId: updated.datasourceId,
                name: updated.name,
                description: updated.description,
                content: updated.content,
                enabled: updated.enabled,
                updatedBy: updated.updatedBy,
                updatedAt: updated.updatedAt,
              })
              .where(eq(skills.id, existing.id))
              .run();

            tx.delete(skillFiles).where(eq(skillFiles.skillId, existing.id)).run();
            for (const file of pkg.files) {
              tx.insert(skillFiles)
                .values({
                  id: randomUUID(),
                  skillId: existing.id,
                  relPath: file.relPath,
                  content: file.content,
                  sizeBytes: file.sizeBytes,
                  isText: file.isText ? 1 : 0,
                  sha256: file.sha256,
                  updatedAt: now,
                })
                .run();
            }
          });

          audit(request, {
            mode: "import_replace",
            name: updated.name,
            scope: updated.scope,
            enabled: updated.enabled === 1,
            fileCount: pkg.files.length,
            scriptCount: pkg.scriptCount,
            fileName,
          });
          return reply.code(200).send({
            skill: toDetailView(db, updated),
            replaced: true,
            warnings: pkg.warnings,
          });
        }

        const inserted: SkillRow = {
          id: randomUUID(),
          scope,
          datasourceId,
          name,
          description,
          content: normalizedContent,
          enabled: enabled ? 1 : 0,
          updatedBy: actorId,
          createdAt: now,
          updatedAt: now,
        };

        db.transaction((tx) => {
          tx.insert(skills).values(inserted).run();
          for (const file of pkg.files) {
            tx.insert(skillFiles)
              .values({
                id: randomUUID(),
                skillId: inserted.id,
                relPath: file.relPath,
                content: file.content,
                sizeBytes: file.sizeBytes,
                isText: file.isText ? 1 : 0,
                sha256: file.sha256,
                updatedAt: now,
              })
              .run();
          }
        });

        audit(request, {
          mode: "import",
          name: inserted.name,
          scope: inserted.scope,
          enabled: inserted.enabled === 1,
          fileCount: pkg.files.length,
          scriptCount: pkg.scriptCount,
          fileName,
        });
        return reply.code(201).send({
          skill: toDetailView(db, inserted),
          replaced: false,
          warnings: pkg.warnings,
        });
      } catch (err) {
        return sendArchiveError(reply, err);
      }
    },
  );

  app.get(
    "/api/admin/skills/:id/files",
    { preHandler: app.requirePermission("admin.skills") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      const query = fileQuerySchema.safeParse(request.query);
      if (!params.success) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }
      if (!query.success) {
        return reply.code(400).send(validationError(query.error.flatten()));
      }
      const skill = findSkill(db, params.data.id);
      if (!skill) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }

      let relPath: string;
      try {
        relPath = normalizeSkillRelPath(query.data.path);
      } catch (error) {
        if (error instanceof SkillArchiveError) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { path: [error.message] }, formErrors: [] }));
        }
        throw error;
      }

      const fileRow = db
        .select()
        .from(skillFiles)
        .where(and(eq(skillFiles.skillId, skill.id), eq(skillFiles.relPath, relPath)))
        .get();
      if (!fileRow) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "附带文件不存在" } });
      }

      const isText = fileRow.isText === 1;
      const truncated = isText && fileRow.sizeBytes > SKILL_MAX_TEXT_EDIT_BYTES;
      const buf = Buffer.isBuffer(fileRow.content) ? fileRow.content : Buffer.from(fileRow.content);
      const content = isText && !truncated ? buf.toString("utf8") : null;

      const approved = isFileRowApproved(fileRow);
      return {
        file: {
          path: fileRow.relPath,
          sizeBytes: fileRow.sizeBytes,
          isText,
          isScript: isScriptRelPath(fileRow.relPath),
          executable: isExecutablePythonScriptPath(fileRow.relPath) && isText,
          approved,
          approvedBy: approved ? fileRow.approvedBy : null,
          approvedAt: approved ? fileRow.approvedAt : null,
          sha256: fileRow.sha256,
          updatedAt: fileRow.updatedAt,
          content,
          truncated,
        },
      };
    },
  );

  app.put(
    "/api/admin/skills/:id/files",
    { preHandler: app.requirePermission("admin.skills") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      const body = upsertFileBodySchema.safeParse(request.body);
      if (!params.success) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }
      if (!body.success) {
        return reply.code(400).send(validationError(body.error.flatten()));
      }
      const skill = findSkill(db, params.data.id);
      if (!skill) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }

      let relPath: string;
      try {
        relPath = normalizeSkillRelPath(body.data.path);
      } catch (error) {
        if (error instanceof SkillArchiveError) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { path: [error.message] }, formErrors: [] }));
        }
        throw error;
      }

      const buf = Buffer.from(body.data.content, "utf8");
      if (buf.length > SKILL_MAX_TEXT_EDIT_BYTES) {
        return reply.code(400).send(
          validationError({
            fieldErrors: { content: [`单文件在线编辑上限为 ${SKILL_MAX_TEXT_EDIT_BYTES} 字节（256 KB）`] },
            formErrors: [],
          }),
        );
      }

      const existingRows = db
        .select({
          id: skillFiles.id,
          relPath: skillFiles.relPath,
          sizeBytes: skillFiles.sizeBytes,
        })
        .from(skillFiles)
        .where(eq(skillFiles.skillId, skill.id))
        .all();

      const lowerTarget = relPath.toLowerCase();
      const caseConflict = existingRows.find(
        (row) => row.relPath.toLowerCase() === lowerTarget && row.relPath !== relPath,
      );
      if (caseConflict) {
        return reply.code(409).send({
          error: {
            code: "CONFLICT",
            message: `已存在大小写冲突的文件路径：${caseConflict.relPath}`,
          },
        });
      }

      const exactExisting = existingRows.find((row) => row.relPath === relPath);
      if (!exactExisting && existingRows.length >= SKILL_MAX_FILES) {
        return reply.code(400).send(
          validationError({
            fieldErrors: { path: [`每个技能最多保留 ${SKILL_MAX_FILES} 个附带文件`] },
            formErrors: [],
          }),
        );
      }

      const otherBytes = existingRows
        .filter((row) => row.relPath !== relPath)
        .reduce((sum, row) => sum + row.sizeBytes, 0);
      const skillMdBytes = Buffer.byteLength(skill.content, "utf8");
      if (otherBytes + buf.length + skillMdBytes > SKILL_MAX_EXTRACTED_BYTES) {
        return reply.code(400).send(
          validationError({
            fieldErrors: { content: ["技能包总大小超过 10 MB 上限"] },
            formErrors: [],
          }),
        );
      }

      const now = Date.now();
      const sha256 = sha256Hex(buf);
      db.transaction((tx) => {
        if (exactExisting) {
          tx.update(skillFiles)
            .set({
              content: buf,
              sizeBytes: buf.length,
              isText: 1,
              sha256,
              // Any modification automatically revokes prior execution approval.
              approvedSha256: null,
              approvedBy: null,
              approvedAt: null,
              updatedAt: now,
            })
            .where(eq(skillFiles.id, exactExisting.id))
            .run();
        } else {
          tx.insert(skillFiles)
            .values({
              id: randomUUID(),
              skillId: skill.id,
              relPath,
              content: buf,
              sizeBytes: buf.length,
              isText: 1,
              sha256,
              approvedSha256: null,
              approvedBy: null,
              approvedAt: null,
              updatedAt: now,
            })
            .run();
        }
        tx.update(skills)
          .set({ updatedAt: now, updatedBy: request.user!.sub })
          .where(eq(skills.id, skill.id))
          .run();
      });

      audit(request, {
        mode: "file_upsert",
        name: skill.name,
        scope: skill.scope,
        path: relPath,
        sizeBytes: buf.length,
      });

      return {
        file: {
          path: relPath,
          sizeBytes: buf.length,
          isText: true,
          isScript: isScriptRelPath(relPath),
          executable: isExecutablePythonScriptPath(relPath),
          approved: false,
          approvedBy: null,
          approvedAt: null,
          sha256,
          updatedAt: now,
          content: body.data.content,
          truncated: false,
        },
      };
    },
  );

  app.delete(
    "/api/admin/skills/:id/files",
    { preHandler: app.requirePermission("admin.skills") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      const query = fileQuerySchema.safeParse(request.query);
      if (!params.success) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }
      if (!query.success) {
        return reply.code(400).send(validationError(query.error.flatten()));
      }
      const skill = findSkill(db, params.data.id);
      if (!skill) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }

      let relPath: string;
      try {
        relPath = normalizeSkillRelPath(query.data.path);
      } catch (error) {
        if (error instanceof SkillArchiveError) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { path: [error.message] }, formErrors: [] }));
        }
        throw error;
      }

      const existing = db
        .select({ id: skillFiles.id })
        .from(skillFiles)
        .where(and(eq(skillFiles.skillId, skill.id), eq(skillFiles.relPath, relPath)))
        .get();
      if (!existing) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "附带文件不存在" } });
      }

      const now = Date.now();
      db.transaction((tx) => {
        tx.delete(skillFiles).where(eq(skillFiles.id, existing.id)).run();
        tx.update(skills)
          .set({ updatedAt: now, updatedBy: request.user!.sub })
          .where(eq(skills.id, skill.id))
          .run();
      });

      audit(request, {
        mode: "file_delete",
        name: skill.name,
        scope: skill.scope,
        path: relPath,
      });

      return { ok: true };
    },
  );

  app.post(
    "/api/admin/skills/:id/files/approve",
    { preHandler: app.requirePermission("admin.skills") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      const body = approveScriptBodySchema.safeParse(request.body);
      if (!params.success) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }
      if (!body.success) {
        return reply.code(400).send(validationError(body.error.flatten()));
      }
      const skill = findSkill(db, params.data.id);
      if (!skill) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }

      let relPath: string;
      try {
        relPath = normalizeSkillRelPath(body.data.path);
      } catch (error) {
        if (error instanceof SkillArchiveError) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { path: [error.message] }, formErrors: [] }));
        }
        throw error;
      }

      if (!isExecutablePythonScriptPath(relPath)) {
        return reply.code(400).send(
          validationError({
            fieldErrors: { path: ["仅支持审核 scripts/ 目录下的 Python (.py) 脚本"] },
            formErrors: [],
          }),
        );
      }

      const fileRow = db
        .select()
        .from(skillFiles)
        .where(and(eq(skillFiles.skillId, skill.id), eq(skillFiles.relPath, relPath)))
        .get();
      if (!fileRow) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "附带文件不存在" } });
      }
      if (fileRow.isText !== 1) {
        return reply.code(400).send(
          validationError({
            fieldErrors: { path: ["二进制文件不能审核为可执行脚本"] },
            formErrors: [],
          }),
        );
      }
      if (fileRow.sha256 !== body.data.sha256.trim()) {
        return reply.code(409).send({
          error: {
            code: "SHA256_MISMATCH",
            message: "脚本内容已变更，请刷新后重新审阅再批准",
          },
        });
      }

      const now = Date.now();
      const actorId = request.user!.sub;
      db.transaction((tx) => {
        tx.update(skillFiles)
          .set({
            approvedSha256: fileRow.sha256,
            approvedBy: actorId,
            approvedAt: now,
          })
          .where(eq(skillFiles.id, fileRow.id))
          .run();
        tx.update(skills)
          .set({ updatedAt: now, updatedBy: actorId })
          .where(eq(skills.id, skill.id))
          .run();
      });

      audit(request, {
        mode: "script_approve",
        name: skill.name,
        scope: skill.scope,
        path: relPath,
        sha256: fileRow.sha256,
      });

      return {
        file: toSkillFileMeta({
          ...fileRow,
          approvedSha256: fileRow.sha256,
          approvedBy: actorId,
          approvedAt: now,
        }),
      };
    },
  );

  app.post(
    "/api/admin/skills/:id/files/revoke",
    { preHandler: app.requirePermission("admin.skills") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      const body = revokeScriptBodySchema.safeParse(request.body);
      if (!params.success) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }
      if (!body.success) {
        return reply.code(400).send(validationError(body.error.flatten()));
      }
      const skill = findSkill(db, params.data.id);
      if (!skill) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "技能不存在" } });
      }

      let relPath: string;
      try {
        relPath = normalizeSkillRelPath(body.data.path);
      } catch (error) {
        if (error instanceof SkillArchiveError) {
          return reply
            .code(400)
            .send(validationError({ fieldErrors: { path: [error.message] }, formErrors: [] }));
        }
        throw error;
      }

      const fileRow = db
        .select()
        .from(skillFiles)
        .where(and(eq(skillFiles.skillId, skill.id), eq(skillFiles.relPath, relPath)))
        .get();
      if (!fileRow) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "附带文件不存在" } });
      }

      const now = Date.now();
      const actorId = request.user!.sub;
      db.transaction((tx) => {
        tx.update(skillFiles)
          .set({
            approvedSha256: null,
            approvedBy: null,
            approvedAt: null,
          })
          .where(eq(skillFiles.id, fileRow.id))
          .run();
        tx.update(skills)
          .set({ updatedAt: now, updatedBy: actorId })
          .where(eq(skills.id, skill.id))
          .run();
      });

      audit(request, {
        mode: "script_revoke",
        name: skill.name,
        scope: skill.scope,
        path: relPath,
      });

      return {
        file: toSkillFileMeta({
          ...fileRow,
          approvedSha256: null,
          approvedBy: null,
          approvedAt: null,
        }),
      };
    },
  );
}
