import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CONTENT_MAX_LENGTH,
  FEEDBACK_MAX_FILES_PER_MESSAGE,
  FEEDBACK_MAX_FILES_PER_TICKET,
  FEEDBACK_STATUSES,
} from "@datachat/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import {
  addAdminFeedbackReply,
  countFeedbackAttachments,
  deleteAdminFeedback,
  findAdminFeedbackAttachment,
  findAdminFeedbackDetail,
  listAdminFeedback,
  markFeedbackReadByAdmin,
  updateAdminFeedbackStatus,
} from "../db/repositories/feedback.js";
import {
  parseFeedbackMultipart,
  readFeedbackAttachmentFile,
  removeFeedbackAttachmentDirs,
} from "../services/feedback-attachments.js";
import {
  mapFeedbackUploadError,
  sendFeedbackAttachmentResponse,
  stageFeedbackAttachments,
} from "./feedback.js";

export interface AdminFeedbackRouteOptions {
  db: Db;
  config: AppConfig;
}

const idParamsSchema = z.object({ id: z.string().uuid() });
const attachmentParamsSchema = z.object({ attachmentId: z.string().uuid() });

const adminListQuerySchema = z.object({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  category: z.enum(FEEDBACK_CATEGORIES).optional(),
  userId: z.string().uuid().optional(),
  q: z.string().trim().max(120).optional(),
  unreadOnly: z
    .enum(["true", "false", "1", "0"])
    .transform((v) => v === "true" || v === "1")
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const adminReplySchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "请填写回复内容")
    .max(FEEDBACK_CONTENT_MAX_LENGTH, "回复内容过长"),
  status: z.enum(FEEDBACK_STATUSES).optional(),
});

const adminStatusSchema = z.object({
  status: z.enum(FEEDBACK_STATUSES),
});

const downloadQuerySchema = z.object({
  download: z.string().optional(),
});

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export async function adminFeedbackRoutes(
  app: FastifyInstance,
  opts: AdminFeedbackRouteOptions,
): Promise<void> {
  const { db, config } = opts;
  const feedbackAdmin = app.requirePermission("admin.feedback");

  app.get("/api/admin/feedback", { preHandler: feedbackAdmin }, async (request, reply) => {
    const parsed = adminListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send(errorBody("VALIDATION", "查询参数不合法"));
    }
    return listAdminFeedback(db, parsed.data);
  });

  app.get("/api/admin/feedback/:id", { preHandler: feedbackAdmin }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
    }
    const before = findAdminFeedbackDetail(db, params.data.id);
    if (!before) {
      return reply.code(404).send(errorBody("NOT_FOUND", "反馈不存在"));
    }
    markFeedbackReadByAdmin(db, params.data.id);
    return { feedback: { ...before, hasUnreadForAdmin: false } };
  });

  app.post(
    "/api/admin/feedback/:id/messages",
    {
      preHandler: feedbackAdmin,
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      let stagedIds: string[] = [];
      try {
        const adminUserId = request.user!.sub;
        let fields: Record<string, unknown>;
        let files: Array<{ fileName: string; buffer: Buffer }>;
        if (request.isMultipart()) {
          const parsed = await parseFeedbackMultipart(request, {
            maxFiles: FEEDBACK_MAX_FILES_PER_MESSAGE,
          });
          fields = {
            content: parsed.fields.content,
            ...(parsed.fields.status ? { status: parsed.fields.status } : {}),
          };
          files = parsed.files;
        } else {
          fields =
            request.body && typeof request.body === "object"
              ? (request.body as Record<string, unknown>)
              : {};
          files = [];
        }

        const body = adminReplySchema.safeParse(fields);
        if (!body.success) {
          const msg = body.error.issues[0]?.message ?? "参数不合法";
          return reply.code(400).send(errorBody("VALIDATION", msg));
        }

        const existing = findAdminFeedbackDetail(db, params.data.id);
        if (!existing) {
          return reply.code(404).send(errorBody("NOT_FOUND", "反馈不存在"));
        }
        if (files.length > 0) {
          const currentTicketFiles = countFeedbackAttachments(db, existing.id);
          if (currentTicketFiles + files.length > FEEDBACK_MAX_FILES_PER_TICKET) {
            return reply
              .code(400)
              .send(
                errorBody(
                  "TOO_MANY_FILES",
                  `单个反馈最多上传 ${FEEDBACK_MAX_FILES_PER_TICKET} 个附件`,
                ),
              );
          }
        }

        const { attachments } = await stageFeedbackAttachments({
          dataDir: config.dataDir,
          uploaderUserId: adminUserId,
          files,
        });
        stagedIds = attachments.map((a) => a.id);

        const result = addAdminFeedbackReply(db, {
          feedbackId: params.data.id,
          adminUserId,
          content: body.data.content,
          nextStatus: body.data.status,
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

  app.patch("/api/admin/feedback/:id", { preHandler: feedbackAdmin }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    const body = adminStatusSchema.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
    }
    const feedback = updateAdminFeedbackStatus(db, params.data.id, body.data.status);
    if (!feedback) {
      return reply.code(404).send(errorBody("NOT_FOUND", "反馈不存在"));
    }
    return { feedback };
  });

  app.delete("/api/admin/feedback/:id", { preHandler: feedbackAdmin }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
    }
    const attachmentIds = deleteAdminFeedback(db, params.data.id);
    if (attachmentIds === null) {
      return reply.code(404).send(errorBody("NOT_FOUND", "反馈不存在"));
    }
    if (attachmentIds.length > 0) {
      await removeFeedbackAttachmentDirs(config.dataDir, attachmentIds);
    }
    return reply.code(204).send();
  });

  app.get(
    "/api/admin/feedback/attachments/:attachmentId",
    { preHandler: feedbackAdmin },
    async (request, reply) => {
      const params = attachmentParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send(errorBody("VALIDATION", "参数不合法"));
      }
      const query = downloadQuerySchema.safeParse(request.query);
      const row = findAdminFeedbackAttachment(db, params.data.attachmentId);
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
