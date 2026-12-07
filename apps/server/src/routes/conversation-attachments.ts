import { randomUUID } from "node:crypto";
import { THINKING_LEVELS } from "@datachat/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import {
  bindAttachmentsToConversation,
  deleteAttachmentRow,
  findOwnedAttachment,
  insertConversationAttachment,
  listAttachmentsByIds,
  listConversationAttachments,
  toConversationAttachmentSummary,
  type ConversationAttachmentSummary,
} from "../db/repositories/conversation-attachments.js";
import {
  createConversation,
  findOwnedConversation,
  touchConversation,
} from "../db/repositories/conversations.js";
import {
  createAgentModelRuntime,
  modelKey,
  resolveChatModel,
} from "../agent/model-runtime.js";
import type { RuntimeManager } from "../agent/runtime.js";
import { resolveDefaultModelId } from "../services/app-settings.js";
import { toConversationResponse } from "../services/conversation-service.js";
import { enabledProviderIds } from "../services/llm-catalog.js";
import {
  ATTACHMENT_MAX_FILES_PER_UPLOAD,
  ATTACHMENT_MAX_PER_CONVERSATION,
  ATTACHMENT_MAX_SIZE_BYTES,
  AttachmentParseError,
  parseAttachmentBuffer,
  toAttachmentImagesMeta,
  toAttachmentTablesMeta,
} from "../services/attachment-parser.js";
import {
  readAttachmentImage,
  readOriginalAttachment,
  readParsedAttachment,
  removeAttachmentDir,
  writeAttachmentBundle,
} from "../services/attachment-store.js";

export interface ConversationAttachmentRouteOptions {
  config: AppConfig;
  db: Db;
  runtime: RuntimeManager;
  getRuntime?: () => Promise<ModelRuntime>;
}

const idParamsSchema = z.object({ id: z.string().uuid() });
const imageParamsSchema = z.object({
  id: z.string().uuid(),
  imageId: z.string().regex(/^(?:img_\d+|page_\d+)$/),
});
const createAttachmentConversationSchema = z.object({
  attachmentIds: z.array(z.string().uuid()).min(1).max(ATTACHMENT_MAX_PER_CONVERSATION),
  title: z.string().trim().min(1).max(100).optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
  thinkingLevel: z.enum(THINKING_LEVELS).optional(),
});

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function mapUploadError(error: unknown): { status: number; code: string; message: string } | null {
  if (error instanceof AttachmentParseError) {
    return { status: error.statusCode, code: error.code, message: error.message };
  }
  const fastifyCode = (error as { code?: unknown } | null)?.code;
  if (fastifyCode === "FST_REQ_FILE_TOO_LARGE") {
    return { status: 413, code: "FILE_TOO_LARGE", message: "单个文件不能超过 20 MB" };
  }
  if (fastifyCode === "FST_FILES_LIMIT") {
    return {
      status: 400,
      code: "TOO_MANY_FILES",
      message: `单次最多上传 ${ATTACHMENT_MAX_FILES_PER_UPLOAD} 个文件`,
    };
  }
  if (fastifyCode === "FST_INVALID_MULTIPART_CONTENT_TYPE") {
    return { status: 400, code: "VALIDATION", message: "请使用 multipart/form-data 上传文件" };
  }
  return null;
}

async function readMultipartAttachments(request: FastifyRequest): Promise<{
  files: Array<{ fileName: string; buffer: Buffer }>;
  conversationId?: string;
}> {
  if (!request.isMultipart()) {
    throw new AttachmentParseError("EMPTY_FILE", "请使用 multipart/form-data 上传文件", 400);
  }
  const files: Array<{ fileName: string; buffer: Buffer }> = [];
  let conversationId: string | undefined;

  for await (const part of request.parts()) {
    if (part.type === "file") {
      const buffer = await part.toBuffer();
      if (part.file.truncated || buffer.length > ATTACHMENT_MAX_SIZE_BYTES) {
        throw new AttachmentParseError(
          "FILE_TOO_LARGE",
          `文件「${part.filename || "unknown"}」超过单个文件 20 MB 上限`,
          413,
        );
      }
      files.push({
        fileName: part.filename || "attachment",
        buffer,
      });
    } else if (part.fieldname === "conversationId") {
      const val = typeof part.value === "string" ? part.value.trim() : "";
      if (val) conversationId = val;
    }
  }

  if (files.length === 0) {
    throw new AttachmentParseError("EMPTY_FILE", "请选择至少一个附件文件", 400);
  }
  if (files.length > ATTACHMENT_MAX_FILES_PER_UPLOAD) {
    throw new AttachmentParseError(
      "TOO_MANY_FILES",
      `单次最多上传 ${ATTACHMENT_MAX_FILES_PER_UPLOAD} 个附件`,
      400,
    );
  }
  return { files, ...(conversationId ? { conversationId } : {}) };
}

export async function conversationAttachmentRoutes(
  app: FastifyInstance,
  opts: ConversationAttachmentRouteOptions,
): Promise<void> {
  let runtimePromise: Promise<ModelRuntime> | undefined;
  const getRuntime =
    opts.getRuntime ??
    (() =>
      (runtimePromise = (runtimePromise ?? createAgentModelRuntime(opts.config, opts.db)).catch(
        (error: unknown) => {
          runtimePromise = undefined;
          throw error;
        },
      )));

  app.post(
    "/api/attachments",
    {
      preHandler: app.requirePermission("chat.use"),
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      try {
        const user = request.user!;
        const { files, conversationId } = await readMultipartAttachments(request);

        if (conversationId) {
          if (!z.string().uuid().safeParse(conversationId).success) {
            return reply.code(400).send(errorBody("VALIDATION", "会话 ID 不合法"));
          }
          const conversation = findOwnedConversation(opts.db, conversationId, user.sub);
          if (!conversation) {
            return reply.code(404).send(errorBody("NOT_FOUND", "会话不存在"));
          }
          if (opts.runtime.isBusy(conversation.id)) {
            return reply.code(409).send(errorBody("CONFLICT", "请等待当前回答结束后再上传附件"));
          }
          const existing = listConversationAttachments(opts.db, conversation.id);
          if (existing.length + files.length > ATTACHMENT_MAX_PER_CONVERSATION) {
            return reply.code(400).send(
              errorBody(
                "TOO_MANY_ATTACHMENTS",
                `单个会话最多保存 ${ATTACHMENT_MAX_PER_CONVERSATION} 个附件`,
              ),
            );
          }
        }

        const createdIds: string[] = [];
        const summaries: ConversationAttachmentSummary[] = [];
        const now = Date.now();

        try {
          for (const file of files) {
            const parsed = await parseAttachmentBuffer(file);
            const id = randomUUID();
            await writeAttachmentBundle({
              dataDir: opts.config.dataDir,
              attachmentId: id,
              originalBuffer: file.buffer,
              parsed,
            });
            createdIds.push(id);
            const row = insertConversationAttachment(opts.db, {
              id,
              conversationId: conversationId ?? null,
              userId: user.sub,
              fileName: parsed.fileName,
              fileType: parsed.fileType,
              mimeType: parsed.mimeType,
              sizeBytes: parsed.sizeBytes,
              status: "ready",
              pageCount: parsed.pageCount,
              charCount: parsed.charCount,
              tableCount: parsed.tableCount,
              imageCount: parsed.imageCount,
              scannedPages: parsed.scannedPages,
              hasVisualContent: parsed.hasVisualContent,
              outline: parsed.outline,
              tables: toAttachmentTablesMeta(parsed.tables),
              images: toAttachmentImagesMeta(parsed.images),
              warnings: parsed.warnings,
              summary: parsed.summary,
              createdAt: now,
            });
            summaries.push(toConversationAttachmentSummary(row));
          }
          if (conversationId) {
            touchConversation(opts.db, conversationId, now);
          }
          return reply.code(201).send({ attachments: summaries });
        } catch (err) {
          for (const id of createdIds) {
            await removeAttachmentDir(opts.config.dataDir, id).catch(() => undefined);
            deleteAttachmentRow(opts.db, id, user.sub);
          }
          throw err;
        }
      } catch (error) {
        const mapped = mapUploadError(error);
        if (mapped) {
          return reply.code(mapped.status).send(errorBody(mapped.code, mapped.message));
        }
        throw error;
      }
    },
  );

  app.post(
    "/api/conversations/attachments",
    {
      preHandler: app.requirePermission("chat.use"),
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const body = createAttachmentConversationSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const user = request.user!;
      const uniqueIds = [...new Set(body.data.attachmentIds)];
      const rows = listAttachmentsByIds(opts.db, uniqueIds, user.sub);
      if (rows.length !== uniqueIds.length) {
        return reply.code(404).send(errorBody("NOT_FOUND", "部分附件不存在或无权访问"));
      }
      if (rows.some((row) => row.conversationId !== null)) {
        return reply.code(400).send(errorBody("VALIDATION", "部分附件已绑定到其他会话"));
      }

      let modelId = body.data.modelId;
      if (modelId !== undefined) {
        const providerIds = enabledProviderIds(opts.db);
        let model: ReturnType<typeof resolveChatModel>;
        try {
          model = resolveChatModel(await getRuntime(), modelId, providerIds);
        } catch {
          return reply.code(503).send(errorBody("MODEL_RUNTIME_UNAVAILABLE", "模型服务不可用"));
        }
        if (!model) {
          return reply.code(400).send(errorBody("VALIDATION", "模型不在白名单中"));
        }
        modelId = modelKey(model);
      } else {
        modelId =
          (await resolveDefaultModelId({
            db: opts.db,
            config: opts.config,
            getRuntime,
          })) ?? undefined;
      }

      const conversation = opts.db.transaction((tx) => {
        const created = createConversation(tx, {
          userId: user.sub,
          sourceKind: "file",
          datasourceId: null,
          title: body.data.title ?? null,
          modelId: modelId ?? null,
          thinkingLevel: body.data.thinkingLevel,
        });
        bindAttachmentsToConversation(tx, uniqueIds, created.id, user.sub);
        return created;
      });

      return reply.code(201).send({
        conversation: toConversationResponse(conversation),
        attachments: listConversationAttachments(opts.db, conversation.id),
      });
    },
  );

  app.get(
    "/api/conversations/:id/attachments",
    { preHandler: app.requirePermission("chat.use") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const conversation = findOwnedConversation(opts.db, params.data.id, request.user!.sub);
      if (!conversation) {
        return reply.code(404).send(errorBody("NOT_FOUND", "会话不存在"));
      }
      return { attachments: listConversationAttachments(opts.db, conversation.id) };
    },
  );

  app.get(
    "/api/attachments/:id",
    { preHandler: app.requirePermission("chat.use") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const row = findOwnedAttachment(opts.db, params.data.id, request.user!.sub);
      if (!row) {
        return reply.code(404).send(errorBody("NOT_FOUND", "附件不存在"));
      }
      const parsed = await readParsedAttachment(opts.config.dataDir, row.id);
      const previewText = parsed
        ? parsed.chunks
            .slice(0, 6)
            .map((c) => (c.pageNumber ? `--- 第 ${c.pageNumber} 页 ---\n${c.text}` : c.text))
            .join("\n\n")
            .slice(0, 12_000)
        : "";
      return {
        attachment: toConversationAttachmentSummary(row),
        previewText,
        hasMorePreview: Boolean(parsed && parsed.chunks.length > 6),
      };
    },
  );

  app.get(
    "/api/attachments/:id/download",
    { preHandler: app.requirePermission("chat.use") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const row = findOwnedAttachment(opts.db, params.data.id, request.user!.sub);
      if (!row) {
        return reply.code(404).send(errorBody("NOT_FOUND", "附件不存在"));
      }
      const buffer = await readOriginalAttachment(
        opts.config.dataDir,
        row.id,
        row.fileName,
        row.fileType,
      );
      if (!buffer) {
        return reply.code(410).send(errorBody("ATTACHMENT_GONE", "原始附件文件已丢失"));
      }
      const encodedName = encodeURIComponent(row.fileName);
      return reply
        .header("Content-Type", row.mimeType)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Disposition", `attachment; filename*=UTF-8''${encodedName}`)
        .send(buffer);
    },
  );

  app.get(
    "/api/attachments/:id/images/:imageId",
    { preHandler: app.requirePermission("chat.use") },
    async (request, reply) => {
      const params = imageParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const row = findOwnedAttachment(opts.db, params.data.id, request.user!.sub);
      if (!row) {
        return reply.code(404).send(errorBody("NOT_FOUND", "附件不存在"));
      }
      const image = await readAttachmentImage({
        dataDir: opts.config.dataDir,
        attachmentId: row.id,
        fileName: row.fileName,
        fileType: row.fileType,
        imageId: params.data.imageId,
      });
      if (!image) {
        return reply.code(404).send(errorBody("NOT_FOUND", "图片不存在"));
      }
      return reply
        .header("Content-Type", image.mimeType)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=3600")
        .send(image.buffer);
    },
  );

  app.delete(
    "/api/attachments/:id",
    { preHandler: app.requirePermission("chat.use") },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const user = request.user!;
      const row = findOwnedAttachment(opts.db, params.data.id, user.sub);
      if (!row) {
        return reply.code(404).send(errorBody("NOT_FOUND", "附件不存在"));
      }
      if (row.conversationId && opts.runtime.isBusy(row.conversationId)) {
        return reply.code(409).send(errorBody("CONFLICT", "请先停止当前回答后再删除附件"));
      }
      await removeAttachmentDir(opts.config.dataDir, row.id).catch(() => undefined);
      deleteAttachmentRow(opts.db, row.id, user.sub);
      return reply.code(204).send();
    },
  );
}
