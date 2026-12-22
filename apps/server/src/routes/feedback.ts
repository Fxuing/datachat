import { randomUUID } from "node:crypto";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CONTENT_MAX_LENGTH,
  FEEDBACK_MAX_FILES_PER_MESSAGE,
  FEEDBACK_MAX_FILES_PER_TICKET,
  FEEDBACK_STATUSES,
  FEEDBACK_TITLE_MAX_LENGTH,
  FEEDBACK_USER_QUOTA_BYTES,
} from "@datachat/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import {
  addUserFeedbackReply,
  countAdminUnreadFeedback,
  countFeedbackAttachments,
  countUserUnreadFeedbackReplies,
  createFeedbackWithMessage,
  FeedbackAttachmentLimitError,
  FeedbackClosedError,
  FeedbackNotFoundError,
  findOwnedFeedback,
  findOwnedFeedbackAttachment,
  findOwnedFeedbackDetail,
  listUserFeedback,
  markFeedbackReadByUser,
  sumUserFeedbackAttachmentBytes,
  type FeedbackAttachmentInput,
} from "../db/repositories/feedback.js";
import {
  FeedbackAttachmentError,
  parseFeedbackMultipart,
  readFeedbackAttachmentFile,
  removeFeedbackAttachmentDirs,
  validateFeedbackFile,
  writeFeedbackAttachmentFile,
} from "../services/feedback-attachments.js";

export interface FeedbackRouteOptions {
  db: Db;
  config: AppConfig;
}

const idParamsSchema = z.object({ id: z.string().uuid() });
const attachmentParamsSchema = z.object({ attachmentId: z.string().uuid() });

const listQuerySchema = z.object({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  category: z.enum(FEEDBACK_CATEGORIES).optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const createFeedbackSchema = z.object({
  category: z.enum(FEEDBACK_CATEGORIES).default("bug"),
  title: z.string().trim().min(1, "请填写反馈标题").max(FEEDBACK_TITLE_MAX_LENGTH, "标题过长"),
  content: z
    .string()
    .trim()
    .min(1, "请填写反馈详情")
    .max(FEEDBACK_CONTENT_MAX_LENGTH, "内容过长"),
});

const replyFeedbackSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "请填写补充说明")
    .max(FEEDBACK_CONTENT_MAX_LENGTH, "内容过长"),
});

const downloadQuerySchema = z.object({
  download: z.string().optional(),
});

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export function mapFeedbackUploadError(
  error: unknown,
): { status: number; code: string; message: string } | null {
  if (error instanceof FeedbackAttachmentError) {
    return { status: error.statusCode, code: error.code, message: error.message };
  }
  if (error instanceof FeedbackClosedError) {
    return { status: 409, code: error.code, message: error.message };
  }
  if (error instanceof FeedbackAttachmentLimitError) {
    return { status: 400, code: error.code, message: error.message };
  }
  if (error instanceof FeedbackNotFoundError) {
    return { status: 404, code: error.code, message: error.message };
  }
  const fastifyCode = (error as { code?: unknown } | null)?.code;
  if (fastifyCode === "FST_REQ_FILE_TOO_LARGE") {
    return { status: 413, code: "FILE_TOO_LARGE", message: "单个文件不能超过 10 MB" };
  }
  if (fastifyCode === "FST_FILES_LIMIT") {
    return {
      status: 400,
      code: "TOO_MANY_FILES",
      message: `单次最多上传 ${FEEDBACK_MAX_FILES_PER_MESSAGE} 个文件`,
    };
  }
  if (fastifyCode === "FST_INVALID_MULTIPART_CONTENT_TYPE") {
    return { status: 400, code: "VALIDATION", message: "请使用 multipart/form-data 上传文件" };
  }
  return null;
}

export function sendFeedbackAttachmentResponse(
  reply: FastifyReply,
  row: { fileName: string; mimeType: string; isImage: number },
  buffer: Buffer,
  forceDownload: boolean,
) {
  const encodedName = encodeURIComponent(row.fileName);
  const inline = row.isImage === 1 && !forceDownload;
  const disposition = inline
    ? `inline; filename*=UTF-8''${encodedName}`
    : `attachment; filename*=UTF-8''${encodedName}`;
  return reply
    .header("Content-Type", row.mimeType)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .header("Cache-Control", "private, max-age=3600")
    .header("Content-Disposition", disposition)
    .send(buffer);
}

async function readFeedbackPayload(
  request: FastifyRequest,
): Promise<{
  fields: Record<string, unknown>;
  files: Array<{ fileName: string; buffer: Buffer }>;
}> {
  if (request.isMultipart()) {
    const parsed = await parseFeedbackMultipart(request, {
      maxFiles: FEEDBACK_MAX_FILES_PER_MESSAGE,
    });
    return { fields: parsed.fields, files: parsed.files };
  }
  const body =
    request.body && typeof request.body === "object"
      ? (request.body as Record<string, unknown>)
      : {};
  return { fields: body, files: [] };
}

export async function stageFeedbackAttachments(input: {
  dataDir: string;
  uploaderUserId: string;
  files: Array<{ fileName: string; buffer: Buffer }>;
}): Promise<{ attachments: FeedbackAttachmentInput[]; totalBytes: number }> {
  if (input.files.length === 0) return { attachments: [], totalBytes: 0 };
  const validated = [];
  let totalBytes = 0;
  for (const file of input.files) {
    const checked = await validateFeedbackFile(file);
    totalBytes += checked.sizeBytes;
    validated.push(checked);
  }
  const writtenIds: string[] = [];
  const attachments: FeedbackAttachmentInput[] = [];
  try {
    for (const file of validated) {
      const id = randomUUID();
      await writeFeedbackAttachmentFile({
        dataDir: input.dataDir,
        attachmentId: id,
        storageExt: file.storageExt,
        buffer: file.buffer,
      });
      writtenIds.push(id);
      attachments.push({
        id,
        uploaderUserId: input.uploaderUserId,
        fileName: file.fileName,
        storageExt: file.storageExt,
        mimeType: file.mimeType,
        isImage: file.isImage,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
      });
    }
    return { attachments, totalBytes };
  } catch (error) {
    await removeFeedbackAttachmentDirs(input.dataDir, writtenIds);
    throw error;
  }
}

export async function feedbackRoutes(
  app: FastifyInstance,
  opts: FeedbackRouteOptions,
): Promise<void> {
  const { db, config } = opts;

  app.get("/api/feedback/unread", { preHandler: app.authenticate }, async (request) => {
    const unreadReplies = countUserUnreadFeedbackReplies(db, request.user!.sub);
    const canAdmin = Boolean(request.access?.permissions.has("admin.feedback"));
    if (canAdmin) {
      return {
        unreadReplies,
        adminUnread: countAdminUnreadFeedback(db),
      };
    }
    return { unreadReplies };
  });

  app.get("/api/feedback", { preHandler: app.authenticate }, async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send(errorBody("VALIDATION", "查询参数不合法"));
    }
    const userId = request.user!.sub;
    const result = listUserFeedback(db, {
      userId,
      ...parsed.data,
    });
    return {
      ...result,
      unreadReplies: countUserUnreadFeedbackReplies(db, userId),
    };
  });

  app.post(
    "/api/feedback",
    {
      preHandler: app.authenticate,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      let stagedIds: string[] = [];
      try {
        const userId = request.user!.sub;
        const { fields, files } = await readFeedbackPayload(request);
        const body = createFeedbackSchema.safeParse(fields);
        if (!body.success) {
          const msg = body.error.issues[0]?.message ?? "参数不合法";
          return reply.code(400).send(errorBody("VALIDATION", msg));
        }

        if (files.length > 0) {
          const existingBytes = sumUserFeedbackAttachmentBytes(db, userId);
          const incomingBytes = files.reduce((sum, f) => sum + f.buffer.length, 0);
          if (existingBytes + incomingBytes > FEEDBACK_USER_QUOTA_BYTES) {
            return reply
              .code(413)
              .send(errorBody("QUOTA_EXCEEDED", "您的反馈附件存储空间已达 200 MB 上限"));
          }
        }

        const { attachments } = await stageFeedbackAttachments({
          dataDir: config.dataDir,
          uploaderUserId: userId,
          files,
        });
        stagedIds = attachments.map((a) => a.id);

        const feedback = createFeedbackWithMessage(db, {
          userId,
          category: body.data.category,
          title: body.data.title,
          content: body.data.content,
          attachments,
        });
        return reply.code(201).send({ feedback });
      } catch (error) {
        if (stagedIds.length > 0) {
          await removeFeedbackAttachmentDirs(config.dataDir, stagedIds);
        }
        const mapped = mapFeedbackUploadError(error);
        if (mapped) {
          return reply.code(mapped.status).send(errorBody(mapped.code, mapped.message));
        }
        throw error;
      }
    },
  );

  app.get("/api/feedback/:id", { preHandler: app.authenticate }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
    }
    const userId = request.user!.sub;
    const before = findOwnedFeedbackDetail(db, params.data.id, userId);
    if (!before) {
      return reply.code(404).send(errorBody("NOT_FOUND", "反馈不存在"));
    }
    markFeedbackReadByUser(db, params.data.id, userId);
    const feedback = { ...before, hasUnreadReply: false };
    return { feedback };
  });

  app.post(
    "/api/feedback/:id/messages",
    {
      preHandler: app.authenticate,
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      let stagedIds: string[] = [];
      try {
        const userId = request.user!.sub;
        const { fields, files } = await readFeedbackPayload(request);
        const body = replyFeedbackSchema.safeParse(fields);
        if (!body.success) {
          const msg = body.error.issues[0]?.message ?? "参数不合法";
          return reply.code(400).send(errorBody("VALIDATION", msg));
        }

        const existing = findOwnedFeedback(db, params.data.id, userId);
        if (!existing) {
          return reply.code(404).send(errorBody("NOT_FOUND", "反馈不存在"));
        }
        if (existing.status === "closed") {
          return reply.code(409).send(errorBody("FEEDBACK_CLOSED", "该反馈已关闭，无法继续补充留言"));
        }
        if (files.length > 0) {
          const currentTicketFiles = countFeedbackAttachments(db, existing.id);
          if (currentTicketFiles + files.length > FEEDBACK_MAX_FILES_PER_TICKET) {
            return reply
              .code(400)
              .send(errorBody("TOO_MANY_FILES", `单个反馈最多上传 ${FEEDBACK_MAX_FILES_PER_TICKET} 个附件`));
          }
          const existingBytes = sumUserFeedbackAttachmentBytes(db, userId);
          const incomingBytes = files.reduce((sum, f) => sum + f.buffer.length, 0);
          if (existingBytes + incomingBytes > FEEDBACK_USER_QUOTA_BYTES) {
            return reply
              .code(413)
              .send(errorBody("QUOTA_EXCEEDED", "您的反馈附件存储空间已达 200 MB 上限"));
          }
        }

        const { attachments } = await stageFeedbackAttachments({
          dataDir: config.dataDir,
          uploaderUserId: userId,
          files,
        });
        stagedIds = attachments.map((a) => a.id);

        const result = addUserFeedbackReply(db, {
          feedbackId: params.data.id,
          userId,
          content: body.data.content,
          attachments,
          maxAttachmentsPerTicket: FEEDBACK_MAX_FILES_PER_TICKET,
        });
        return reply.code(201).send(result);
      } catch (error) {
        if (stagedIds.length > 0) {
          await removeFeedbackAttachmentDirs(config.dataDir, stagedIds);
        }
        const mapped = mapFeedbackUploadError(error);
        if (mapped) {
          return reply.code(mapped.status).send(errorBody(mapped.code, mapped.message));
        }
        throw error;
      }
    },
  );

  app.get(
    "/api/feedback/attachments/:attachmentId",
    { preHandler: app.authenticate },
    async (request, reply) => {
      const params = attachmentParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const query = downloadQuerySchema.safeParse(request.query);
      const row = findOwnedFeedbackAttachment(db, params.data.attachmentId, request.user!.sub);
      if (!row) {
        return reply.code(404).send(errorBody("NOT_FOUND", "附件不存在"));
      }
      const buffer = await readFeedbackAttachmentFile(config.dataDir, row.id, row.storageExt);
      if (!buffer) {
        return reply.code(410).send(errorBody("ATTACHMENT_GONE", "附件文件已丢失"));
      }
      const forceDownload = query.success && query.data.download === "1";
      return sendFeedbackAttachmentResponse(reply, row, buffer, forceDownload);
    },
  );
}
