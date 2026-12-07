import { access, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Db } from "../db/client.js";
import {
  deleteDraftAttachmentsByIds,
  listExpiredDraftAttachmentIds,
  type AttachmentFileType,
  type AttachmentImageMeta,
} from "../db/repositories/conversation-attachments.js";
import {
  renderPdfPagePng,
  type ParsedAttachmentChunk,
  type ParsedAttachmentResult,
  type ParsedAttachmentTable,
} from "./attachment-parser.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_ID_RE = /^(?:img_\d+|page_\d+)$/;

export interface StoredParsedAttachment {
  chunks: ParsedAttachmentChunk[];
  tables: ParsedAttachmentTable[];
  images: Array<AttachmentImageMeta & { relativePath?: string }>;
}

export function assertValidAttachmentId(id: string): string {
  if (!UUID_RE.test(id)) {
    throw new Error(`非法的附件 ID: ${id}`);
  }
  return id;
}

export function resolveAttachmentDir(dataDir: string, attachmentId: string): string {
  assertValidAttachmentId(attachmentId);
  const root = path.resolve(dataDir, "attachments");
  const target = path.resolve(root, attachmentId);
  if (!target.startsWith(root + path.sep)) {
    throw new Error("附件路径越界");
  }
  return target;
}

function originalExtensionFor(fileName: string, fileType: AttachmentFileType): string {
  const ext = path.extname(fileName).toLowerCase().replace(/^\./, "");
  if (ext && /^[a-z0-9]{1,8}$/.test(ext)) return ext;
  return fileType === "image" ? "png" : fileType;
}

export async function writeAttachmentBundle(input: {
  dataDir: string;
  attachmentId: string;
  originalBuffer: Buffer;
  parsed: ParsedAttachmentResult;
}): Promise<void> {
  const dir = resolveAttachmentDir(input.dataDir, input.attachmentId);
  const imagesDir = path.join(dir, "images");
  await mkdir(imagesDir, { recursive: true });

  try {
    const ext = originalExtensionFor(input.parsed.fileName, input.parsed.fileType);
    await writeFile(path.join(dir, `original.${ext}`), input.originalBuffer);

    const imageMetaEntries: Array<AttachmentImageMeta & { relativePath?: string }> = [];
    for (const img of input.parsed.images) {
      let relativePath: string | undefined;
      if (img.buffer && img.buffer.length > 0) {
        const rel = path.posix.join("images", `${img.imageId}.${img.extension}`);
        await writeFile(path.join(dir, rel), img.buffer);
        relativePath = rel;
      }
      imageMetaEntries.push({
        imageId: img.imageId,
        label: img.label,
        mimeType: img.mimeType,
        ...(img.pageNumber !== undefined ? { pageNumber: img.pageNumber } : {}),
        ...(img.width !== undefined ? { width: img.width } : {}),
        ...(img.height !== undefined ? { height: img.height } : {}),
        ...(img.sizeBytes > 0 ? { sizeBytes: img.sizeBytes } : {}),
        kind: img.kind,
        ...(relativePath ? { relativePath } : {}),
      });
    }

    const payload: StoredParsedAttachment = {
      chunks: input.parsed.chunks,
      tables: input.parsed.tables,
      images: imageMetaEntries,
    };
    await writeFile(path.join(dir, "parsed.json"), JSON.stringify(payload), "utf8");
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readParsedAttachment(
  dataDir: string,
  attachmentId: string,
): Promise<StoredParsedAttachment | null> {
  const dir = resolveAttachmentDir(dataDir, attachmentId);
  try {
    const raw = await readFile(path.join(dir, "parsed.json"), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredParsedAttachment>;
    return {
      chunks: Array.isArray(parsed.chunks) ? parsed.chunks : [],
      tables: Array.isArray(parsed.tables) ? parsed.tables : [],
      images: Array.isArray(parsed.images) ? parsed.images : [],
    };
  } catch {
    return null;
  }
}

export async function readOriginalAttachment(
  dataDir: string,
  attachmentId: string,
  fileName: string,
  fileType: AttachmentFileType,
): Promise<Buffer | null> {
  const dir = resolveAttachmentDir(dataDir, attachmentId);
  const ext = originalExtensionFor(fileName, fileType);
  const target = path.resolve(dir, `original.${ext}`);
  if (!target.startsWith(dir + path.sep)) return null;
  try {
    return await readFile(target);
  } catch {
    return null;
  }
}

export async function readAttachmentImage(input: {
  dataDir: string;
  attachmentId: string;
  fileName: string;
  fileType: AttachmentFileType;
  imageId: string;
}): Promise<{ buffer: Buffer; mimeType: string } | null> {
  if (!IMAGE_ID_RE.test(input.imageId)) return null;
  const dir = resolveAttachmentDir(input.dataDir, input.attachmentId);
  const parsed = await readParsedAttachment(input.dataDir, input.attachmentId);
  const meta = parsed?.images.find((item) => item.imageId === input.imageId);
  if (!meta) return null;

  if (meta.relativePath) {
    const resolved = path.resolve(dir, meta.relativePath);
    if (!resolved.startsWith(dir + path.sep)) return null;
    try {
      return { buffer: await readFile(resolved), mimeType: meta.mimeType };
    } catch {
      return null;
    }
  }

  if (meta.kind === "pdf_page" && meta.pageNumber && input.fileType === "pdf") {
    const pagesDir = path.join(dir, "pages");
    const cacheFile = path.resolve(pagesDir, `page-${meta.pageNumber}.png`);
    if (!cacheFile.startsWith(dir + path.sep)) return null;
    try {
      await access(cacheFile);
      return { buffer: await readFile(cacheFile), mimeType: "image/png" };
    } catch {
      // Render on demand and cache
    }
    const pdfBuffer = await readOriginalAttachment(
      input.dataDir,
      input.attachmentId,
      input.fileName,
      input.fileType,
    );
    if (!pdfBuffer) return null;
    const png = renderPdfPagePng(pdfBuffer, meta.pageNumber);
    await mkdir(pagesDir, { recursive: true });
    await writeFile(cacheFile, png);
    return { buffer: png, mimeType: "image/png" };
  }

  return null;
}

export async function removeAttachmentDir(dataDir: string, attachmentId: string): Promise<void> {
  if (!UUID_RE.test(attachmentId)) return;
  const dir = resolveAttachmentDir(dataDir, attachmentId);
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

export async function removeAttachmentDirs(
  dataDir: string,
  attachmentIds: readonly string[],
): Promise<void> {
  for (const id of attachmentIds) {
    await removeAttachmentDir(dataDir, id).catch(() => undefined);
  }
}

export async function attachmentDirBytes(
  dataDir: string,
  attachmentIds: readonly string[],
): Promise<number> {
  let total = 0;
  for (const id of attachmentIds) {
    if (!UUID_RE.test(id)) continue;
    const dir = resolveAttachmentDir(dataDir, id);
    try {
      const parsed = await stat(path.join(dir, "parsed.json")).catch(() => null);
      if (parsed) total += parsed.size;
    } catch {
      // ignore
    }
  }
  return total;
}

export async function cleanupExpiredDraftAttachments(
  db: Db,
  dataDir: string,
  maxAgeMs = 24 * 60 * 60 * 1000,
  now = Date.now(),
): Promise<number> {
  const expiredIds = listExpiredDraftAttachmentIds(db, now - maxAgeMs);
  if (expiredIds.length === 0) return 0;
  await removeAttachmentDirs(dataDir, expiredIds);
  deleteDraftAttachmentsByIds(db, expiredIds);
  return expiredIds.length;
}
