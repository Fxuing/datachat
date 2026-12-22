import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  FEEDBACK_ALLOWED_EXTENSIONS,
  FEEDBACK_MAX_FILES_PER_MESSAGE,
  FEEDBACK_MAX_FILE_SIZE_BYTES,
  FEEDBACK_MAX_TOTAL_UPLOAD_BYTES,
} from "@datachat/shared";
import type { FastifyRequest } from "fastify";
import JSZip from "jszip";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORAGE_EXT_RE = /^[a-z0-9]{1,8}$/;
const MAX_OFFICE_ZIP_ENTRIES = 1_000;
const MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES = 30 * 1024 * 1024;
const MAX_FILENAME_LENGTH = 160;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export type FeedbackAttachmentErrorCode =
  | "EMPTY_FILE"
  | "FILE_TOO_LARGE"
  | "TOTAL_SIZE_TOO_LARGE"
  | "TOO_MANY_FILES"
  | "UNSUPPORTED_FILE_TYPE"
  | "INVALID_FILE_CONTENT"
  | "QUOTA_EXCEEDED";

export class FeedbackAttachmentError extends Error {
  constructor(
    readonly code: FeedbackAttachmentErrorCode,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = "FeedbackAttachmentError";
  }
}

interface AllowedFileSpec {
  storageExt: string;
  mimeType: string;
  isImage: boolean;
  kind: "png" | "jpg" | "webp" | "gif" | "pdf" | "docx" | "xlsx" | "text" | "json";
}

const ALLOWED_SPECS: Record<string, AllowedFileSpec> = {
  ".png": { storageExt: "png", mimeType: "image/png", isImage: true, kind: "png" },
  ".jpg": { storageExt: "jpg", mimeType: "image/jpeg", isImage: true, kind: "jpg" },
  ".jpeg": { storageExt: "jpg", mimeType: "image/jpeg", isImage: true, kind: "jpg" },
  ".webp": { storageExt: "webp", mimeType: "image/webp", isImage: true, kind: "webp" },
  ".gif": { storageExt: "gif", mimeType: "image/gif", isImage: true, kind: "gif" },
  ".pdf": { storageExt: "pdf", mimeType: "application/pdf", isImage: false, kind: "pdf" },
  ".txt": { storageExt: "txt", mimeType: "text/plain; charset=utf-8", isImage: false, kind: "text" },
  ".log": { storageExt: "log", mimeType: "text/plain; charset=utf-8", isImage: false, kind: "text" },
  ".md": { storageExt: "md", mimeType: "text/markdown; charset=utf-8", isImage: false, kind: "text" },
  ".csv": { storageExt: "csv", mimeType: "text/csv; charset=utf-8", isImage: false, kind: "text" },
  ".json": { storageExt: "json", mimeType: "application/json; charset=utf-8", isImage: false, kind: "json" },
  ".docx": {
    storageExt: "docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    isImage: false,
    kind: "docx",
  },
  ".xlsx": {
    storageExt: "xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    isImage: false,
    kind: "xlsx",
  },
};

export interface ValidatedFeedbackFile {
  fileName: string;
  storageExt: string;
  mimeType: string;
  isImage: boolean;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

export function sanitizeFeedbackFileName(raw: string): string {
  // Strip both POSIX and Windows directory separators to defeat traversal filenames.
  const withoutNull = raw.replaceAll("\u0000", "");
  const normalized = withoutNull.replaceAll("\\", "/");
  const base = path.posix.basename(normalized).trim();
  const cleaned = [...base]
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "attachment";
  if (cleaned.length <= MAX_FILENAME_LENGTH) return cleaned;

  const ext = path.extname(cleaned);
  if (ext && ext.length < MAX_FILENAME_LENGTH - 8) {
    const stem = cleaned.slice(0, MAX_FILENAME_LENGTH - ext.length).trim();
    return `${stem || "attachment"}${ext}`;
  }
  return cleaned.slice(0, MAX_FILENAME_LENGTH);
}

function hasPrefix(buffer: Buffer, bytes: readonly number[]): boolean {
  if (buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
}

function isPngBuffer(buffer: Buffer): boolean {
  return hasPrefix(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

function isJpegBuffer(buffer: Buffer): boolean {
  return hasPrefix(buffer, [0xff, 0xd8, 0xff]);
}

function isWebpBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

function isGifBuffer(buffer: Buffer): boolean {
  if (buffer.length < 6) return false;
  const header = buffer.subarray(0, 6).toString("ascii");
  return header === "GIF87a" || header === "GIF89a";
}

function isPdfBuffer(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}

function isZipHeader(buffer: Buffer): boolean {
  return hasPrefix(buffer, [0x50, 0x4b, 0x03, 0x04]);
}

async function validateOfficeZip(
  buffer: Buffer,
  fileName: string,
  requiredEntry: "word/document.xml" | "xl/workbook.xml",
): Promise<void> {
  if (!isZipHeader(buffer)) {
    throw new FeedbackAttachmentError(
      "INVALID_FILE_CONTENT",
      `文件「${fileName}」内容与扩展名不匹配`,
      400,
    );
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new FeedbackAttachmentError(
      "INVALID_FILE_CONTENT",
      `文件「${fileName}」不是有效的 Office 文档`,
      400,
    );
  }
  const entries = Object.values(zip.files);
  if (entries.length === 0 || entries.length > MAX_OFFICE_ZIP_ENTRIES) {
    throw new FeedbackAttachmentError(
      "INVALID_FILE_CONTENT",
      `文件「${fileName}」内部条目数量异常，已拒绝上传`,
      400,
    );
  }
  if (!zip.file("[Content_Types].xml") || !zip.file(requiredEntry)) {
    throw new FeedbackAttachmentError(
      "INVALID_FILE_CONTENT",
      `文件「${fileName}」缺少必要的 Office 文档结构`,
      400,
    );
  }
  let uncompressedBytes = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    const raw = entry as unknown as { _data?: { uncompressedSize?: number } };
    const hinted = raw._data?.uncompressedSize;
    if (typeof hinted === "number" && hinted > 0) {
      uncompressedBytes += hinted;
      if (uncompressedBytes > MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES) {
        throw new FeedbackAttachmentError(
          "INVALID_FILE_CONTENT",
          `文件「${fileName}」解压体积异常，已拒绝上传`,
          400,
        );
      }
      continue;
    }
    const content = await entry.async("uint8array");
    uncompressedBytes += content.byteLength;
    if (uncompressedBytes > MAX_OFFICE_ZIP_UNCOMPRESSED_BYTES) {
      throw new FeedbackAttachmentError(
        "INVALID_FILE_CONTENT",
        `文件「${fileName}」解压体积异常，已拒绝上传`,
        400,
      );
    }
  }
}

function validateTextBuffer(buffer: Buffer, fileName: string, parseJson: boolean): void {
  if (buffer.includes(0x00)) {
    throw new FeedbackAttachmentError(
      "INVALID_FILE_CONTENT",
      `文件「${fileName}」包含非法二进制字节`,
      400,
    );
  }
  let decoded: string;
  try {
    decoded = utf8Decoder.decode(buffer);
  } catch {
    throw new FeedbackAttachmentError(
      "INVALID_FILE_CONTENT",
      `文件「${fileName}」不是有效的 UTF-8 文本文件`,
      400,
    );
  }
  if (parseJson) {
    try {
      JSON.parse(decoded);
    } catch {
      throw new FeedbackAttachmentError(
        "INVALID_FILE_CONTENT",
        `文件「${fileName}」不是有效的 JSON 文件`,
        400,
      );
    }
  }
}

export async function validateFeedbackFile(input: {
  fileName: string;
  buffer: Buffer;
}): Promise<ValidatedFeedbackFile> {
  const fileName = sanitizeFeedbackFileName(input.fileName);
  const { buffer } = input;

  if (buffer.length === 0) {
    throw new FeedbackAttachmentError("EMPTY_FILE", `文件「${fileName}」为空文件`, 400);
  }
  if (buffer.length > FEEDBACK_MAX_FILE_SIZE_BYTES) {
    throw new FeedbackAttachmentError(
      "FILE_TOO_LARGE",
      `文件「${fileName}」超过单个文件 10 MB 上限`,
      413,
    );
  }

  const ext = path.extname(fileName).toLowerCase();
  const spec = ALLOWED_SPECS[ext];
  if (!spec) {
    throw new FeedbackAttachmentError(
      "UNSUPPORTED_FILE_TYPE",
      `不支持上传「${fileName}」，仅允许 ${FEEDBACK_ALLOWED_EXTENSIONS.join("、")}`,
      400,
    );
  }

  switch (spec.kind) {
    case "png":
      if (!isPngBuffer(buffer)) {
        throw new FeedbackAttachmentError("INVALID_FILE_CONTENT", `文件「${fileName}」不是有效的 PNG 图片`, 400);
      }
      break;
    case "jpg":
      if (!isJpegBuffer(buffer)) {
        throw new FeedbackAttachmentError("INVALID_FILE_CONTENT", `文件「${fileName}」不是有效的 JPEG 图片`, 400);
      }
      break;
    case "webp":
      if (!isWebpBuffer(buffer)) {
        throw new FeedbackAttachmentError("INVALID_FILE_CONTENT", `文件「${fileName}」不是有效的 WebP 图片`, 400);
      }
      break;
    case "gif":
      if (!isGifBuffer(buffer)) {
        throw new FeedbackAttachmentError("INVALID_FILE_CONTENT", `文件「${fileName}」不是有效的 GIF 图片`, 400);
      }
      break;
    case "pdf":
      if (!isPdfBuffer(buffer)) {
        throw new FeedbackAttachmentError("INVALID_FILE_CONTENT", `文件「${fileName}」不是有效的 PDF 文档`, 400);
      }
      break;
    case "docx":
      await validateOfficeZip(buffer, fileName, "word/document.xml");
      break;
    case "xlsx":
      await validateOfficeZip(buffer, fileName, "xl/workbook.xml");
      break;
    case "text":
      validateTextBuffer(buffer, fileName, false);
      break;
    case "json":
      validateTextBuffer(buffer, fileName, true);
      break;
  }

  const sha256 = createHash("sha256").update(buffer).digest("hex");
  return {
    fileName,
    storageExt: spec.storageExt,
    mimeType: spec.mimeType,
    isImage: spec.isImage,
    sizeBytes: buffer.length,
    sha256,
    buffer,
  };
}

export async function parseFeedbackMultipart(
  request: FastifyRequest,
  opts?: { maxFiles?: number; maxFileSizeBytes?: number; maxTotalBytes?: number },
): Promise<{
  fields: Record<string, string>;
  files: Array<{ fileName: string; buffer: Buffer }>;
}> {
  const maxFiles = opts?.maxFiles ?? FEEDBACK_MAX_FILES_PER_MESSAGE;
  const maxFileSizeBytes = opts?.maxFileSizeBytes ?? FEEDBACK_MAX_FILE_SIZE_BYTES;
  const maxTotalBytes = opts?.maxTotalBytes ?? FEEDBACK_MAX_TOTAL_UPLOAD_BYTES;
  const fields: Record<string, string> = {};
  const files: Array<{ fileName: string; buffer: Buffer }> = [];
  let totalBytes = 0;

  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (files.length >= maxFiles) {
        // Drain stream so Fastify finishes parsing cleanly before returning error.
        part.file.resume();
        throw new FeedbackAttachmentError(
          "TOO_MANY_FILES",
          `单次最多上传 ${maxFiles} 个文件`,
          400,
        );
      }
      const chunks: Buffer[] = [];
      let fileBytes = 0;
      for await (const chunk of part.file) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        fileBytes += buf.length;
        totalBytes += buf.length;
        if (fileBytes > maxFileSizeBytes) {
          part.file.resume();
          throw new FeedbackAttachmentError(
            "FILE_TOO_LARGE",
            `文件「${sanitizeFeedbackFileName(part.filename || "attachment")}」超过单个文件 10 MB 上限`,
            413,
          );
        }
        if (totalBytes > maxTotalBytes) {
          part.file.resume();
          throw new FeedbackAttachmentError(
            "TOTAL_SIZE_TOO_LARGE",
            "单次上传文件总大小不能超过 25 MB",
            413,
          );
        }
        chunks.push(buf);
      }
      if (part.file.truncated) {
        throw new FeedbackAttachmentError(
          "FILE_TOO_LARGE",
          `文件「${sanitizeFeedbackFileName(part.filename || "attachment")}」超过上传大小上限`,
          413,
        );
      }
      files.push({
        fileName: part.filename || "attachment",
        buffer: Buffer.concat(chunks),
      });
    } else if (typeof part.value === "string") {
      fields[part.fieldname] = part.value;
    }
  }

  return { fields, files };
}

export function resolveFeedbackAttachmentDir(dataDir: string, attachmentId: string): string {
  if (!UUID_RE.test(attachmentId)) {
    throw new Error(`非法的反馈附件 ID: ${attachmentId}`);
  }
  const root = path.resolve(dataDir, "feedback-attachments");
  const target = path.resolve(root, attachmentId);
  if (!target.startsWith(root + path.sep)) {
    throw new Error("反馈附件路径越界");
  }
  return target;
}

export function resolveFeedbackAttachmentPath(
  dataDir: string,
  attachmentId: string,
  storageExt: string,
): string {
  if (!STORAGE_EXT_RE.test(storageExt)) {
    throw new Error(`非法的反馈附件扩展名: ${storageExt}`);
  }
  const dir = resolveFeedbackAttachmentDir(dataDir, attachmentId);
  const target = path.resolve(dir, `file.${storageExt}`);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error("反馈附件路径越界");
  }
  return target;
}

export async function writeFeedbackAttachmentFile(input: {
  dataDir: string;
  attachmentId: string;
  storageExt: string;
  buffer: Buffer;
}): Promise<void> {
  const dir = resolveFeedbackAttachmentDir(input.dataDir, input.attachmentId);
  const filePath = resolveFeedbackAttachmentPath(input.dataDir, input.attachmentId, input.storageExt);
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(filePath, input.buffer);
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readFeedbackAttachmentFile(
  dataDir: string,
  attachmentId: string,
  storageExt: string,
): Promise<Buffer | null> {
  let filePath: string;
  try {
    filePath = resolveFeedbackAttachmentPath(dataDir, attachmentId, storageExt);
  } catch {
    return null;
  }
  try {
    return await readFile(filePath);
  } catch {
    return null;
  }
}

export async function removeFeedbackAttachmentDir(
  dataDir: string,
  attachmentId: string,
): Promise<void> {
  if (!UUID_RE.test(attachmentId)) return;
  const dir = resolveFeedbackAttachmentDir(dataDir, attachmentId);
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

export async function removeFeedbackAttachmentDirs(
  dataDir: string,
  attachmentIds: readonly string[],
): Promise<void> {
  for (const id of attachmentIds) {
    await removeFeedbackAttachmentDir(dataDir, id).catch(() => undefined);
  }
}
