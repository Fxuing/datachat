import { Type, type Static } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  findConversationAttachment,
  listConversationAttachments,
} from "../../db/repositories/conversation-attachments.js";
import { searchAttachmentChunks } from "../../services/attachment-parser.js";
import { readAttachmentImage, readParsedAttachment } from "../../services/attachment-store.js";
import { errorResult, safeJsonStringify, textResult, type AgentToolContext } from "./context.js";

const DEFAULT_READ_MAX_CHARS = 12_000;
const MAX_READ_CHARS = 24_000;
const MAX_INSPECT_IMAGES = 4;

const listAttachmentsParameters = Type.Object({});

export type ListAttachmentsParams = Static<typeof listAttachmentsParameters>;

export interface AttachmentToolDetails {
  attachmentId?: string;
  fileName?: string;
  count?: number;
  message?: string;
  code?: string;
}

export function createListAttachmentsTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof listAttachmentsParameters, AttachmentToolDetails> {
  return {
    name: "list_attachments",
    label: "查看附件列表",
    description:
      "列出当前会话已上传的 Word/PDF/文本/图片附件，包含页数、字数、目录大纲、提取表格清单、插图或扫描页列表，以及当前模型是否支持视觉看图。",
    parameters: listAttachmentsParameters,
    async execute() {
      const attachments = listConversationAttachments(ctx.db, ctx.conversationId).filter(
        (att) => att.status === "ready",
      );
      const modelSupportsVision = ctx.modelSupportsVision === true;
      return textResult(
        safeJsonStringify({
          modelSupportsVision,
          attachments: attachments.map((att) => ({
            attachmentId: att.id,
            fileName: att.fileName,
            fileType: att.fileType,
            pageCount: att.pageCount,
            charCount: att.charCount,
            tableCount: att.tableCount,
            imageCount: att.imageCount,
            scannedPages: att.scannedPages,
            hasVisualContent: att.hasVisualContent,
            outline: att.outline.slice(0, 30),
            tables: att.tables.map((t) => ({
              tableId: t.tableId,
              title: t.title,
              pageNumber: t.pageNumber,
              rowCount: t.rowCount,
              columns: t.columns,
            })),
            images: att.images.map((img) => ({
              imageId: img.imageId,
              label: img.label,
              pageNumber: img.pageNumber,
              kind: img.kind,
            })),
            warnings: att.warnings,
            summary: att.summary,
          })),
        }),
        {
          count: attachments.length,
          message: `当前会话共有 ${attachments.length} 个可用附件`,
        },
      );
    },
  };
}

const readAttachmentParameters = Type.Object({
  attachmentId: Type.String({ minLength: 1, description: "附件 ID（来自上下文或 list_attachments）" }),
  pageStart: Type.Optional(Type.Integer({ minimum: 1, description: "PDF 起始页码（从 1 开始）" })),
  pageEnd: Type.Optional(Type.Integer({ minimum: 1, description: "PDF 结束页码（含）" })),
  chunkStart: Type.Optional(
    Type.Integer({ minimum: 0, description: "分块起始索引（从 0 开始，用于按块翻页）" }),
  ),
  maxChars: Type.Optional(
    Type.Integer({
      minimum: 500,
      maximum: MAX_READ_CHARS,
      description: `单次返回的最大字符数（默认 ${DEFAULT_READ_MAX_CHARS}）`,
    }),
  ),
});

export type ReadAttachmentParams = Static<typeof readAttachmentParameters>;

export function createReadAttachmentTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof readAttachmentParameters, AttachmentToolDetails> {
  return {
    name: "read_attachment",
    label: "读取附件内容",
    description:
      "按页码范围（PDF）或分块索引（Word/Markdown/文本）分段读取附件正文、Markdown 表格与图片锚点。",
    parameters: readAttachmentParameters,
    async execute(_toolCallId, params) {
      const row = findConversationAttachment(ctx.db, params.attachmentId, ctx.conversationId, ctx.userId);
      if (!row || row.status !== "ready") {
        return errorResult<AttachmentToolDetails>(
          "ATTACHMENT_NOT_FOUND",
          `未找到附件 ${params.attachmentId} 或它不属于当前会话`,
          { attachmentId: params.attachmentId, code: "ATTACHMENT_NOT_FOUND" },
        );
      }
      const parsed = await readParsedAttachment(ctx.config.dataDir, row.id);
      if (!parsed) {
        return errorResult<AttachmentToolDetails>(
          "ATTACHMENT_DATA_GONE",
          `附件「${row.fileName}」的解析内容已丢失`,
          { attachmentId: row.id, fileName: row.fileName, code: "ATTACHMENT_DATA_GONE" },
        );
      }

      const maxChars = Math.min(MAX_READ_CHARS, Math.max(500, params.maxChars ?? DEFAULT_READ_MAX_CHARS));
      let candidates = parsed.chunks;
      if (params.pageStart !== undefined || params.pageEnd !== undefined) {
        const start = params.pageStart ?? 1;
        const end = params.pageEnd ?? start;
        candidates = candidates.filter(
          (c) => c.pageNumber !== undefined && c.pageNumber >= start && c.pageNumber <= end,
        );
      } else if (params.chunkStart !== undefined) {
        candidates = candidates.filter((c) => c.chunkIndex >= params.chunkStart!);
      }

      const collected: Array<{
        chunkIndex: number;
        pageNumber?: number;
        heading?: string;
        text: string;
      }> = [];
      let usedChars = 0;
      let hasMore = false;

      for (const chunk of candidates) {
        if (collected.length > 0 && usedChars + chunk.text.length > maxChars) {
          hasMore = true;
          break;
        }
        const text =
          collected.length === 0 && chunk.text.length > maxChars
            ? chunk.text.slice(0, maxChars)
            : chunk.text;
        usedChars += text.length;
        collected.push({
          chunkIndex: chunk.chunkIndex,
          ...(chunk.pageNumber !== undefined ? { pageNumber: chunk.pageNumber } : {}),
          ...(chunk.heading ? { heading: chunk.heading } : {}),
          text,
        });
        if (text.length < chunk.text.length) {
          hasMore = true;
          break;
        }
      }

      const lastChunk = collected.at(-1);
      if (!hasMore && lastChunk) {
        const nextExists = parsed.chunks.some((c) => c.chunkIndex > lastChunk.chunkIndex);
        if (nextExists && (params.pageStart === undefined && params.pageEnd === undefined)) {
          hasMore = true;
        }
      }

      const nextChunkStart = lastChunk ? lastChunk.chunkIndex + 1 : undefined;
      return textResult(
        safeJsonStringify({
          attachmentId: row.id,
          fileName: row.fileName,
          fileType: row.fileType,
          pageCount: row.pageCount,
          totalChunks: parsed.chunks.length,
          chunks: collected,
          hasMore,
          ...(hasMore && nextChunkStart !== undefined ? { nextChunkStart } : {}),
        }),
        {
          attachmentId: row.id,
          fileName: row.fileName,
          count: collected.length,
          message: `已读取「${row.fileName}」${collected.length} 段内容`,
        },
      );
    },
  };
}

const searchAttachmentParameters = Type.Object({
  query: Type.String({ minLength: 1, maxLength: 200, description: "搜索关键词或短语" }),
  attachmentId: Type.Optional(
    Type.String({ minLength: 1, description: "可选：限定只搜索某一个附件 ID" }),
  ),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 20, description: "最多返回片段数（默认 8）" }),
  ),
});

export type SearchAttachmentParams = Static<typeof searchAttachmentParameters>;

export function createSearchAttachmentTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof searchAttachmentParameters, AttachmentToolDetails> {
  return {
    name: "search_attachment",
    label: "检索附件内容",
    description: "按关键词在当前会话附件的正文和章节标题中检索最相关的片段与页码。",
    parameters: searchAttachmentParameters,
    async execute(_toolCallId, params) {
      const targetRows = params.attachmentId
        ? (() => {
            const single = findConversationAttachment(
              ctx.db,
              params.attachmentId,
              ctx.conversationId,
              ctx.userId,
            );
            return single ? [single] : [];
          })()
        : listConversationAttachments(ctx.db, ctx.conversationId).map((s) =>
            findConversationAttachment(ctx.db, s.id, ctx.conversationId, ctx.userId),
          );

      const validRows = targetRows.filter(
        (r): r is NonNullable<typeof r> => Boolean(r && r.status === "ready"),
      );
      if (params.attachmentId && validRows.length === 0) {
        return errorResult<AttachmentToolDetails>(
          "ATTACHMENT_NOT_FOUND",
          `未找到附件 ${params.attachmentId} 或它不属于当前会话`,
          { attachmentId: params.attachmentId, code: "ATTACHMENT_NOT_FOUND" },
        );
      }

      const sources = [];
      for (const row of validRows) {
        const parsed = await readParsedAttachment(ctx.config.dataDir, row.id);
        if (parsed && parsed.chunks.length > 0) {
          sources.push({
            attachmentId: row.id,
            fileName: row.fileName,
            chunks: parsed.chunks,
          });
        }
      }

      const hits = searchAttachmentChunks(sources, params.query, params.limit ?? 8);
      return textResult(
        safeJsonStringify({
          query: params.query,
          hitCount: hits.length,
          hits,
        }),
        {
          ...(params.attachmentId ? { attachmentId: params.attachmentId } : {}),
          count: hits.length,
          message: `检索到 ${hits.length} 条相关片段`,
        },
      );
    },
  };
}

const inspectAttachmentImageParameters = Type.Object({
  attachmentId: Type.String({ minLength: 1, description: "附件 ID" }),
  imageIds: Type.Array(
    Type.String({
      minLength: 1,
      description: "图片或 PDF 页图 ID（如 img_1、page_3）",
    }),
    { minItems: 1, maxItems: MAX_INSPECT_IMAGES, description: `单次最多查看 ${MAX_INSPECT_IMAGES} 张图片` },
  ),
});

export type InspectAttachmentImageParams = Static<typeof inspectAttachmentImageParameters>;

export function createInspectAttachmentImageTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof inspectAttachmentImageParameters, AttachmentToolDetails> {
  return {
    name: "inspect_attachment_image",
    label: "查看附件图片/扫描页",
    description:
      "按需查看 Word 内嵌图片、独立上传图片或 PDF 扫描/图表页渲染图。仅当当前模型支持视觉时可用。",
    parameters: inspectAttachmentImageParameters,
    async execute(_toolCallId, params) {
      const row = findConversationAttachment(ctx.db, params.attachmentId, ctx.conversationId, ctx.userId);
      if (!row || row.status !== "ready") {
        return errorResult<AttachmentToolDetails>(
          "ATTACHMENT_NOT_FOUND",
          `未找到附件 ${params.attachmentId} 或它不属于当前会话`,
          { attachmentId: params.attachmentId, code: "ATTACHMENT_NOT_FOUND" },
        );
      }

      if (ctx.modelSupportsVision !== true) {
        return errorResult<AttachmentToolDetails>(
          "VISION_NOT_SUPPORTED",
          `当前模型不支持视觉能力，无法查看「${row.fileName}」的图片或扫描页（${params.imageIds.join("、")}）。请在回答中明确告知用户上述图片未能解析，不要猜测图中内容。`,
          {
            attachmentId: row.id,
            fileName: row.fileName,
            code: "VISION_NOT_SUPPORTED",
          },
        );
      }

      const contentBlocks: Array<
        { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
      > = [];
      const loadedLabels: string[] = [];
      const missingIds: string[] = [];

      for (const imageId of params.imageIds.slice(0, MAX_INSPECT_IMAGES)) {
        const img = await readAttachmentImage({
          dataDir: ctx.config.dataDir,
          attachmentId: row.id,
          fileName: row.fileName,
          fileType: row.fileType,
          imageId,
        });
        if (!img) {
          missingIds.push(imageId);
          continue;
        }
        loadedLabels.push(imageId);
        contentBlocks.push({
          type: "image",
          data: img.buffer.toString("base64"),
          mimeType: img.mimeType,
        });
      }

      if (loadedLabels.length === 0) {
        return errorResult<AttachmentToolDetails>(
          "IMAGE_NOT_FOUND",
          `在「${row.fileName}」中未找到请求的图片或页图：${params.imageIds.join("、")}`,
          { attachmentId: row.id, fileName: row.fileName, code: "IMAGE_NOT_FOUND" },
        );
      }

      const summaryNote = `已加载「${row.fileName}」的视觉内容：${loadedLabels.join("、")}${
        missingIds.length > 0 ? `（未找到：${missingIds.join("、")}）` : ""
      }。请直接根据图片内容进行分析。`;

      return {
        content: [{ type: "text", text: summaryNote }, ...contentBlocks] as unknown as Array<{
          type: "text";
          text: string;
        }>,
        details: {
          attachmentId: row.id,
          fileName: row.fileName,
          count: loadedLabels.length,
          message: `已查看 ${loadedLabels.length} 张图片`,
        },
      };
    },
  };
}
