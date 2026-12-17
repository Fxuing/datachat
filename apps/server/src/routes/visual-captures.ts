import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { findOwnedRun } from "../db/repositories/runs.js";
import type { RuntimeManager } from "../agent/runtime.js";
import {
  VISUAL_CAPTURE_ALLOWED_MIME_TYPES,
  VISUAL_CAPTURE_MAX_IMAGE_BYTES,
  detectImageMimeType,
  type VisualCaptureSubmission,
} from "../agent/visual-capture-bridge.js";

export interface VisualCaptureRouteOptions {
  db: Db;
  runtime: RuntimeManager;
}

const paramsSchema = z.object({
  id: z.string().uuid(),
  requestId: z.string().trim().min(1).max(128),
});

const submitBodySchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    mimeType: z.enum(VISUAL_CAPTURE_ALLOWED_MIME_TYPES),
    dataBase64: z.string().min(1),
    width: z.number().int().positive().max(4096).optional(),
    height: z.number().int().positive().max(4096).optional(),
    source: z.enum(["live", "offscreen"]).optional(),
  }),
  z.object({
    ok: z.literal(false),
    code: z.string().trim().min(1).max(64).optional(),
    message: z.string().trim().min(1).max(500).optional(),
  }),
]);

function error(code: string, message: string) {
  return { error: { code, message } };
}

function decodeBase64Image(raw: string): Buffer | null {
  const normalized = raw.replace(/\s+/g, "");
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
    return null;
  }
  const buffer = Buffer.from(normalized, "base64");
  return buffer.length > 0 ? buffer : null;
}

export async function visualCaptureRoutes(
  app: FastifyInstance,
  opts: VisualCaptureRouteOptions,
): Promise<void> {
  app.post(
    "/api/runs/:id/visual-captures/:requestId",
    {
      bodyLimit: 4 * 1024 * 1024,
      preHandler: app.requirePermission("chat.use"),
    },
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      const body = submitBodySchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send(error("VALIDATION", "参数不合法"));
      }

      const run = findOwnedRun(opts.db, params.data.id, request.user!.sub);
      if (!run) {
        return reply.code(404).send(error("NOT_FOUND", "运行不存在"));
      }

      let submission: VisualCaptureSubmission;
      if (body.data.ok) {
        const buffer = decodeBase64Image(body.data.dataBase64);
        if (!buffer || buffer.length > VISUAL_CAPTURE_MAX_IMAGE_BYTES) {
          return reply.code(400).send(error("INVALID_IMAGE", "截图图片为空或超过 2 MB 上限"));
        }
        const detected = detectImageMimeType(buffer);
        if (!detected || detected !== body.data.mimeType) {
          return reply.code(400).send(error("INVALID_IMAGE", "截图图片格式与声明类型不匹配"));
        }
        submission = {
          ok: true,
          imageBuffer: buffer,
          mimeType: body.data.mimeType,
          ...(body.data.width !== undefined ? { width: body.data.width } : {}),
          ...(body.data.height !== undefined ? { height: body.data.height } : {}),
          ...(body.data.source !== undefined ? { source: body.data.source } : {}),
        };
      } else {
        submission = {
          ok: false,
          ...(body.data.code !== undefined ? { code: body.data.code } : {}),
          ...(body.data.message !== undefined ? { message: body.data.message } : {}),
        };
      }

      const verdict = opts.runtime.submitVisualCapture(
        run.conversationId,
        run.id,
        params.data.requestId,
        submission,
      );
      if (!verdict.accepted) {
        const status = verdict.code === "INVALID_IMAGE" ? 400 : 409;
        return reply
          .code(status)
          .send(error(verdict.code ?? "CAPTURE_REJECTED", verdict.message ?? "截图请求已结束"));
      }

      return reply.code(204).send();
    },
  );
}
