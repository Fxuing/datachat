import path from "node:path";
import * as mupdf from "mupdf";
import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import type {
  AttachmentFileType,
  AttachmentImageMeta,
  AttachmentOutlineItem,
  AttachmentTableColumnMeta,
  AttachmentTableMeta,
} from "../db/repositories/conversation-attachments.js";
import { decodeCsvBuffer } from "./file-import.js";

export const ATTACHMENT_MAX_SIZE_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_MAX_FILES_PER_UPLOAD = 5;
export const ATTACHMENT_MAX_PER_CONVERSATION = 20;
export const ATTACHMENT_MAX_PDF_PAGES = 200;
export const ATTACHMENT_MAX_IMAGES_PER_FILE = 30;
export const ATTACHMENT_MAX_PDF_VISUAL_PAGES = 60;
export const ATTACHMENT_MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const ATTACHMENT_MAX_ZIP_ENTRIES = 1_000;
export const ATTACHMENT_CHUNK_SIZE = 1_800;
export const PDF_SCANNED_MIN_CHARS = 50;
export const PDF_RENDER_MAX_EDGE = 1_568;

export type AttachmentErrorCode =
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_FILE_TYPE"
  | "EMPTY_FILE"
  | "TOO_MANY_FILES"
  | "TOO_MANY_ATTACHMENTS"
  | "ENCRYPTED_PDF"
  | "PARSE_ERROR"
  | "INVALID_IMAGE";

export class AttachmentParseError extends Error {
  constructor(
    readonly code: AttachmentErrorCode,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = "AttachmentParseError";
  }
}

export interface ParsedAttachmentChunk {
  chunkIndex: number;
  pageNumber?: number;
  heading?: string;
  text: string;
}

export interface ParsedAttachmentTable {
  tableId: string;
  title: string;
  pageNumber?: number;
  rowCount: number;
  columns: AttachmentTableColumnMeta[];
  sampleRows: Array<Array<string | number | null>>;
  rows: Array<Array<string | number | null>>;
}

export interface ExtractedAttachmentImage {
  imageId: string;
  label: string;
  mimeType: string;
  extension: string;
  pageNumber?: number;
  width?: number;
  height?: number;
  sizeBytes: number;
  kind: "embedded" | "pdf_page" | "standalone";
  buffer?: Buffer;
}

export interface ParsedAttachmentResult {
  fileName: string;
  fileType: AttachmentFileType;
  mimeType: string;
  sizeBytes: number;
  pageCount: number;
  charCount: number;
  tableCount: number;
  imageCount: number;
  scannedPages: number[];
  hasVisualContent: boolean;
  outline: AttachmentOutlineItem[];
  tables: ParsedAttachmentTable[];
  images: ExtractedAttachmentImage[];
  chunks: ParsedAttachmentChunk[];
  warnings: string[];
  summary: string;
}

export interface AttachmentSearchHit {
  attachmentId: string;
  fileName: string;
  chunkIndex: number;
  pageNumber?: number;
  heading?: string;
  score: number;
  snippet: string;
}

const MIME_BY_EXT: Record<string, { fileType: AttachmentFileType; mimeType: string; ext: string }> = {
  ".docx": {
    fileType: "docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ext: "docx",
  },
  ".pdf": { fileType: "pdf", mimeType: "application/pdf", ext: "pdf" },
  ".txt": { fileType: "txt", mimeType: "text/plain", ext: "txt" },
  ".md": { fileType: "md", mimeType: "text/markdown", ext: "md" },
  ".png": { fileType: "image", mimeType: "image/png", ext: "png" },
  ".jpg": { fileType: "image", mimeType: "image/jpeg", ext: "jpg" },
  ".jpeg": { fileType: "image", mimeType: "image/jpeg", ext: "jpg" },
  ".webp": { fileType: "image", mimeType: "image/webp", ext: "webp" },
};

const MEDIA_MIME_BY_EXT: Record<string, { mimeType: string; ext: string }> = {
  ".png": { mimeType: "image/png", ext: "png" },
  ".jpg": { mimeType: "image/jpeg", ext: "jpg" },
  ".jpeg": { mimeType: "image/jpeg", ext: "jpg" },
  ".webp": { mimeType: "image/webp", ext: "webp" },
  ".gif": { mimeType: "image/gif", ext: "gif" },
};

function safeFileName(raw: string): string {
  const base = path.basename(raw.trim() || "attachment");
  return base || "attachment";
}

export function detectAttachmentType(
  fileName: string,
): { fileType: AttachmentFileType; mimeType: string; ext: string } {
  const safe = safeFileName(fileName);
  const ext = path.extname(safe).toLowerCase();
  if (ext === ".doc") {
    throw new AttachmentParseError(
      "UNSUPPORTED_FILE_TYPE",
      "暂不支持旧版 .doc 格式，请先在 Word 中另存为 .docx 后上传",
      400,
    );
  }
  const found = MIME_BY_EXT[ext];
  if (!found) {
    throw new AttachmentParseError(
      "UNSUPPORTED_FILE_TYPE",
      `文件「${safe}」格式不支持，目前支持 .docx、.pdf、.md、.txt 及 .png/.jpg/.webp 图片`,
      400,
    );
  }
  return found;
}

function parseImageDimensions(
  buffer: Buffer,
  mimeType: string,
): { width?: number; height?: number } {
  if (mimeType === "image/png" && buffer.length >= 24) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }
  if (mimeType === "image/jpeg") {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1]!;
      const len = buffer.readUInt16BE(offset + 2);
      if (len < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + len;
    }
  }
  if (mimeType === "image/webp" && buffer.length >= 30) {
    const chunk = buffer.subarray(12, 16).toString("ascii");
    if (chunk === "VP8 " && buffer.length >= 30) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === "VP8X" && buffer.length >= 30) {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      };
    }
  }
  return {};
}

function validateImageMagic(buffer: Buffer, mimeType: string, fileName: string): void {
  if (mimeType === "image/png") {
    const ok =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;
    if (!ok) {
      throw new AttachmentParseError("INVALID_IMAGE", `图片「${fileName}」不是有效的 PNG 文件`);
    }
    return;
  }
  if (mimeType === "image/jpeg") {
    const ok = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (!ok) {
      throw new AttachmentParseError("INVALID_IMAGE", `图片「${fileName}」不是有效的 JPEG 文件`);
    }
    return;
  }
  if (mimeType === "image/webp") {
    const ok =
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP";
    if (!ok) {
      throw new AttachmentParseError("INVALID_IMAGE", `图片「${fileName}」不是有效的 WebP 文件`);
    }
  }
}

function chunkTextSegments(
  segments: Array<{ text: string; heading?: string; pageNumber?: number }>,
  maxChunkSize = ATTACHMENT_CHUNK_SIZE,
): ParsedAttachmentChunk[] {
  const chunks: ParsedAttachmentChunk[] = [];
  let buffer = "";
  let currentHeading: string | undefined;
  let currentPage: number | undefined;

  const flush = () => {
    const trimmed = buffer.trim();
    if (!trimmed) {
      buffer = "";
      return;
    }
    chunks.push({
      chunkIndex: chunks.length,
      ...(currentPage !== undefined ? { pageNumber: currentPage } : {}),
      ...(currentHeading ? { heading: currentHeading } : {}),
      text: trimmed,
    });
    buffer = "";
  };

  for (const seg of segments) {
    const text = seg.text.trim();
    if (!text) continue;
    if (
      currentPage !== undefined &&
      seg.pageNumber !== undefined &&
      seg.pageNumber !== currentPage
    ) {
      flush();
    }
    if (buffer.length > 0 && buffer.length + text.length + 2 > maxChunkSize) {
      flush();
    }
    if (!buffer) {
      currentHeading = seg.heading;
      currentPage = seg.pageNumber;
    } else if (!currentHeading && seg.heading) {
      currentHeading = seg.heading;
    }
    if (text.length > maxChunkSize) {
      flush();
      let offset = 0;
      while (offset < text.length) {
        const slice = text.slice(offset, offset + maxChunkSize).trim();
        if (slice) {
          chunks.push({
            chunkIndex: chunks.length,
            ...(seg.pageNumber !== undefined ? { pageNumber: seg.pageNumber } : {}),
            ...(seg.heading ? { heading: seg.heading } : {}),
            text: slice,
          });
        }
        offset += maxChunkSize;
      }
      currentHeading = seg.heading;
      currentPage = seg.pageNumber;
      continue;
    }
    buffer = buffer ? `${buffer}\n\n${text}` : text;
  }
  flush();
  return chunks;
}

function buildSummary(input: {
  fileName: string;
  fileType: AttachmentFileType;
  pageCount: number;
  charCount: number;
  tableCount: number;
  imageCount: number;
  scannedPages: number[];
  chunks: ParsedAttachmentChunk[];
}): string {
  const parts: string[] = [];
  if (input.fileType === "image") {
    return `图片文件「${input.fileName}」`;
  }
  if (input.pageCount > 0) parts.push(`共 ${input.pageCount} 页`);
  if (input.charCount > 0) parts.push(`约 ${input.charCount.toLocaleString("zh-CN")} 字`);
  if (input.tableCount > 0) parts.push(`${input.tableCount} 张表格`);
  if (input.imageCount > 0) parts.push(`${input.imageCount} 个视觉/图片内容`);
  if (input.scannedPages.length > 0) {
    parts.push(`含 ${input.scannedPages.length} 页扫描/低文本页`);
  }
  const preview = input.chunks[0]?.text.replace(/\s+/g, " ").slice(0, 140) ?? "";
  return preview ? `${parts.join("，")}。节选：${preview}` : parts.join("，");
}

function inferTableMetaAndRows(input: {
  tableId: string;
  title: string;
  pageNumber?: number;
  grid: string[][];
}): ParsedAttachmentTable | null {
  const nonEmptyRows = input.grid.filter((row) => row.some((cell) => cell.trim() !== ""));
  if (nonEmptyRows.length < 2) return null;
  const colCount = Math.max(...nonEmptyRows.map((r) => r.length));
  if (colCount < 2) return null;

  const headerRow = nonEmptyRows[0]!;
  const usedNames = new Set<string>();
  const columns: AttachmentTableColumnMeta[] = [];
  for (let c = 0; c < colCount; c += 1) {
    const raw = (headerRow[c] ?? "").trim() || `col_${c + 1}`;
    let name = raw;
    let suffix = 2;
    while (usedNames.has(name.toLowerCase())) {
      name = `${raw}_${suffix}`;
      suffix += 1;
    }
    usedNames.add(name.toLowerCase());
    columns.push({ name, type: "string" });
  }

  const bodyRows = nonEmptyRows.slice(1);
  const parsedRows: Array<Array<string | number | null>> = bodyRows.map((row) =>
    columns.map((_, c) => {
      const raw = (row[c] ?? "").trim();
      if (!raw) return null;
      const cleaned = raw.replace(/,/g, "");
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned) && !/^0\d+$/.test(cleaned.replace(/^[+-]/, ""))) {
        const num = Number(cleaned);
        if (Number.isFinite(num)) return num;
      }
      return raw;
    }),
  );

  for (let c = 0; c < columns.length; c += 1) {
    const nonNull = parsedRows.map((r) => r[c]).filter((v) => v !== null);
    if (nonNull.length > 0 && nonNull.every((v) => typeof v === "number")) {
      columns[c]!.type = "number";
    }
  }

  return {
    tableId: input.tableId,
    title: input.title,
    ...(input.pageNumber !== undefined ? { pageNumber: input.pageNumber } : {}),
    rowCount: parsedRows.length,
    columns,
    sampleRows: parsedRows.slice(0, 3),
    rows: parsedRows,
  };
}

function gridToMarkdownTable(grid: string[][]): string {
  const nonEmpty = grid.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmpty.length === 0) return "";
  const width = Math.max(...nonEmpty.map((r) => r.length));
  if (width === 0) return "";
  const formatRow = (row: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => (row[i] ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim()).join(" | ")} |`;
  const lines = [formatRow(nonEmpty[0]!), `| ${new Array(width).fill("---").join(" | ")} |`];
  for (let i = 1; i < nonEmpty.length; i += 1) {
    lines.push(formatRow(nonEmpty[i]!));
  }
  return lines.join("\n");
}

// --- Ordered XML helpers for .docx ---

type OrderedXmlNode = Record<string, unknown>;

const orderedXmlParser = new XMLParser({
  ignoreAttributes: false,
  preserveOrder: true,
  trimValues: false,
  parseTagValue: false,
  attributeNamePrefix: "@_",
});

const plainXmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
});

function nodeTagName(node: OrderedXmlNode): string | undefined {
  for (const key of Object.keys(node)) {
    if (key !== ":@" && key !== "#text") return key;
  }
  return undefined;
}

function nodeChildren(node: OrderedXmlNode): OrderedXmlNode[] {
  const tag = nodeTagName(node);
  if (!tag) return [];
  const val = node[tag];
  return Array.isArray(val) ? (val as OrderedXmlNode[]) : [];
}

function nodeAttrs(node: OrderedXmlNode): Record<string, unknown> {
  const attrs = node[":@"];
  return attrs && typeof attrs === "object" ? (attrs as Record<string, unknown>) : {};
}

function findFirstChild(nodes: OrderedXmlNode[], tag: string): OrderedXmlNode | undefined {
  return nodes.find((n) => nodeTagName(n) === tag);
}

function collectOrderedDescendants(nodes: OrderedXmlNode[], tag: string): OrderedXmlNode[] {
  const out: OrderedXmlNode[] = [];
  const walk = (list: OrderedXmlNode[]) => {
    for (const n of list) {
      const name = nodeTagName(n);
      if (name === tag) out.push(n);
      const children = nodeChildren(n);
      if (children.length > 0) walk(children);
    }
  };
  walk(nodes);
  return out;
}

function extractTextFromNodes(nodes: OrderedXmlNode[]): string {
  const parts: string[] = [];
  const walk = (list: OrderedXmlNode[]) => {
    for (const n of list) {
      if (typeof n["#text"] === "string") {
        parts.push(n["#text"]);
        continue;
      }
      const tag = nodeTagName(n);
      if (!tag) continue;
      if (tag === "w:tab") {
        parts.push("\t");
        continue;
      }
      if (tag === "w:br" || tag === "w:cr") {
        parts.push("\n");
        continue;
      }
      walk(nodeChildren(n));
    }
  };
  walk(nodes);
  return parts.join("");
}

function resolveDocxHeadingLevel(pPrNode: OrderedXmlNode | undefined): number | undefined {
  if (!pPrNode) return undefined;
  const children = nodeChildren(pPrNode);
  const pStyle = findFirstChild(children, "w:pStyle");
  const styleVal = pStyle ? String(nodeAttrs(pStyle)["@_w:val"] ?? "") : "";
  const styleMatch = styleVal.match(/^(?:Heading|heading|标题|Title)\s*(\d)?$/i);
  if (styleMatch) {
    if (styleMatch[1]) {
      const level = Number(styleMatch[1]);
      if (level >= 1 && level <= 6) return level;
    }
    return 1;
  }
  const outlineLvl = findFirstChild(children, "w:outlineLvl");
  if (outlineLvl) {
    const val = Number(nodeAttrs(outlineLvl)["@_w:val"]);
    if (Number.isInteger(val) && val >= 0 && val <= 5) {
      return val + 1;
    }
  }
  return undefined;
}

function normalizeZipMediaPath(target: string): string {
  const clean = target.replace(/\\/g, "/");
  if (clean.startsWith("/")) return clean.slice(1);
  if (clean.startsWith("word/")) return clean;
  return path.posix.normalize(path.posix.join("word", clean));
}

async function parseDocxBuffer(
  buffer: Buffer,
  fileName: string,
): Promise<ParsedAttachmentResult> {
  const isZip =
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04;
  if (!isZip) {
    throw new AttachmentParseError(
      "PARSE_ERROR",
      `文件「${fileName}」不是有效的 .docx 文档`,
      400,
    );
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (error) {
    throw new AttachmentParseError(
      "PARSE_ERROR",
      `无法解压 .docx 文档「${fileName}」：${error instanceof Error ? error.message : String(error)}`,
      400,
    );
  }

  const entries = Object.values(zip.files);
  if (entries.length > ATTACHMENT_MAX_ZIP_ENTRIES) {
    throw new AttachmentParseError(
      "PARSE_ERROR",
      `文档「${fileName}」内部文件数量超出安全限制`,
      400,
    );
  }

  let totalDecompressed = 0;
  const readZipBinary = async (entryPath: string): Promise<Buffer | null> => {
    const entry = zip.file(entryPath);
    if (!entry || entry.dir) return null;
    const data = await entry.async("nodebuffer");
    totalDecompressed += data.length;
    if (totalDecompressed > ATTACHMENT_MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new AttachmentParseError(
        "PARSE_ERROR",
        `文档「${fileName}」解压体积超过 50 MB 安全限制`,
        400,
      );
    }
    return data;
  };

  const docXmlBuf = await readZipBinary("word/document.xml");
  if (!docXmlBuf) {
    throw new AttachmentParseError(
      "PARSE_ERROR",
      `文件「${fileName}」缺少 word/document.xml，不是有效的 Word 文档`,
      400,
    );
  }

  const relMap = new Map<string, string>();
  const relsBuf = await readZipBinary("word/_rels/document.xml.rels");
  if (relsBuf) {
    try {
      const parsedRels = plainXmlParser.parse(relsBuf.toString("utf8")) as {
        Relationships?: { Relationship?: unknown };
      };
      const rawRels = parsedRels.Relationships?.Relationship;
      const list = Array.isArray(rawRels) ? rawRels : rawRels ? [rawRels] : [];
      for (const rel of list) {
        if (!rel || typeof rel !== "object") continue;
        const r = rel as Record<string, unknown>;
        const id = typeof r["@_Id"] === "string" ? r["@_Id"] : "";
        const target = typeof r["@_Target"] === "string" ? r["@_Target"] : "";
        if (id && target) relMap.set(id, normalizeZipMediaPath(target));
      }
    } catch {
      // Ignore malformed optional rels
    }
  }

  const parsedDoc = orderedXmlParser.parse(docXmlBuf.toString("utf8")) as OrderedXmlNode[];
  const docRoot = findFirstChild(parsedDoc, "w:document");
  const bodyNode = docRoot ? findFirstChild(nodeChildren(docRoot), "w:body") : undefined;
  if (!bodyNode) {
    throw new AttachmentParseError("PARSE_ERROR", `文档「${fileName}」结构为空`, 400);
  }

  const segments: Array<{ text: string; heading?: string }> = [];
  const outline: AttachmentOutlineItem[] = [];
  const tables: ParsedAttachmentTable[] = [];
  const images: ExtractedAttachmentImage[] = [];
  const warnings: string[] = [];
  const extractedImageIdsByPath = new Map<string, string>();
  let currentHeading: string | undefined;

  const extractParagraphImages = async (pNode: OrderedXmlNode): Promise<string[]> => {
    const markers: string[] = [];
    const blips = collectOrderedDescendants(nodeChildren(pNode), "a:blip");
    const vImages = collectOrderedDescendants(nodeChildren(pNode), "v:imagedata");
    const rIds: string[] = [];
    for (const blip of blips) {
      const attrs = nodeAttrs(blip);
      const rId = attrs["@_r:embed"] ?? attrs["@_r:link"];
      if (typeof rId === "string" && rId) rIds.push(rId);
    }
    for (const vImg of vImages) {
      const attrs = nodeAttrs(vImg);
      const rId = attrs["@_r:id"] ?? attrs["@_o:relid"];
      if (typeof rId === "string" && rId) rIds.push(rId);
    }

    for (const rId of rIds) {
      const mediaPath = relMap.get(rId);
      if (!mediaPath) continue;
      const existingId = extractedImageIdsByPath.get(mediaPath);
      if (existingId) {
        markers.push(`[图片 ${existingId}: ${path.posix.basename(mediaPath)}]`);
        continue;
      }
      const mediaExt = path.posix.extname(mediaPath).toLowerCase();
      const mediaType = MEDIA_MIME_BY_EXT[mediaExt];
      if (!mediaType) {
        warnings.push(`已跳过不支持的矢量/内嵌媒体格式：${path.posix.basename(mediaPath)}`);
        markers.push(`[图片: 未支持的格式 ${path.posix.basename(mediaPath)}]`);
        continue;
      }
      if (images.length >= ATTACHMENT_MAX_IMAGES_PER_FILE) {
        if (!warnings.some((w) => w.includes("图片数量上限"))) {
          warnings.push(`文档内嵌图片超过 ${ATTACHMENT_MAX_IMAGES_PER_FILE} 张，超出部分未提取`);
        }
        continue;
      }
      const imgBuf = await readZipBinary(mediaPath);
      if (!imgBuf || imgBuf.length === 0) continue;
      const imageId = `img_${images.length + 1}`;
      const dims = parseImageDimensions(imgBuf, mediaType.mimeType);
      extractedImageIdsByPath.set(mediaPath, imageId);
      images.push({
        imageId,
        label: path.posix.basename(mediaPath),
        mimeType: mediaType.mimeType,
        extension: mediaType.ext,
        ...(dims.width ? { width: dims.width } : {}),
        ...(dims.height ? { height: dims.height } : {}),
        sizeBytes: imgBuf.length,
        kind: "embedded",
        buffer: imgBuf,
      });
      markers.push(`[图片 ${imageId}: ${path.posix.basename(mediaPath)}]`);
    }
    return markers;
  };

  const processNodes = async (nodes: OrderedXmlNode[]): Promise<void> => {
    for (const node of nodes) {
      const tag = nodeTagName(node);
      if (!tag) continue;
      if (tag === "w:sdt") {
        const sdtContent = findFirstChild(nodeChildren(node), "w:sdtContent");
        if (sdtContent) await processNodes(nodeChildren(sdtContent));
        continue;
      }
      if (tag === "w:p") {
        const children = nodeChildren(node);
        const pPr = findFirstChild(children, "w:pPr");
        const headingLevel = resolveDocxHeadingLevel(pPr);
        const text = extractTextFromNodes(children).replace(/\r\n/g, "\n").trim();
        const imageMarkers = await extractParagraphImages(node);
        const combined = [text, ...imageMarkers].filter(Boolean).join(" ");
        if (!combined) continue;
        if (headingLevel && text) {
          currentHeading = text.slice(0, 120);
          outline.push({ level: headingLevel, title: currentHeading });
          segments.push({
            text: `${"#".repeat(headingLevel)} ${combined}`,
            heading: currentHeading,
          });
        } else {
          segments.push({ text: combined, heading: currentHeading });
        }
        continue;
      }
      if (tag === "w:tbl") {
        const rows = nodeChildren(node).filter((c) => nodeTagName(c) === "w:tr");
        const grid: string[][] = [];
        for (const row of rows) {
          const cells = nodeChildren(row).filter((c) => nodeTagName(c) === "w:tc");
          const rowValues: string[] = [];
          for (const cell of cells) {
            const cellParagraphs = nodeChildren(cell).filter((c) => nodeTagName(c) === "w:p");
            const cellText =
              cellParagraphs.length > 0
                ? cellParagraphs
                    .map((p) => extractTextFromNodes(nodeChildren(p)).trim())
                    .filter(Boolean)
                    .join(" ")
                : extractTextFromNodes(nodeChildren(cell)).trim();
            rowValues.push(cellText);
          }
          grid.push(rowValues);
        }
        const mdTable = gridToMarkdownTable(grid);
        if (mdTable) {
          segments.push({ text: mdTable, heading: currentHeading });
        }
        const tableId = `table_${tables.length + 1}`;
        const parsedTable = inferTableMetaAndRows({
          tableId,
          title: currentHeading ? `${currentHeading}（表格 ${tables.length + 1}）` : `表格 ${tables.length + 1}`,
          grid,
        });
        if (parsedTable) tables.push(parsedTable);
      }
    }
  };

  await processNodes(nodeChildren(bodyNode));

  const chunks = chunkTextSegments(segments);
  // Map outline entries to approximate chunk index.
  for (const item of outline) {
    const hit = chunks.find((c) => c.heading === item.title || c.text.includes(item.title));
    if (hit) item.chunkIndex = hit.chunkIndex;
  }

  const charCount = chunks.reduce((sum, c) => sum + c.text.length, 0);
  if (charCount === 0 && tables.length === 0 && images.length === 0) {
    throw new AttachmentParseError("EMPTY_FILE", `文档「${fileName}」没有可提取的内容`, 400);
  }

  return {
    fileName,
    fileType: "docx",
    mimeType: MIME_BY_EXT[".docx"]!.mimeType,
    sizeBytes: buffer.length,
    pageCount: 0,
    charCount,
    tableCount: tables.length,
    imageCount: images.length,
    scannedPages: [],
    hasVisualContent: images.length > 0,
    outline,
    tables,
    images,
    chunks,
    warnings,
    summary: buildSummary({
      fileName,
      fileType: "docx",
      pageCount: 0,
      charCount,
      tableCount: tables.length,
      imageCount: images.length,
      scannedPages: [],
      chunks,
    }),
  };
}

// --- PDF parsing via mupdf ---

function extractPdfOutline(doc: mupdf.Document): AttachmentOutlineItem[] {
  const out: AttachmentOutlineItem[] = [];
  let rawOutline: unknown;
  try {
    rawOutline = doc.loadOutline();
  } catch {
    return out;
  }
  const walk = (items: unknown, level: number) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { title?: unknown; page?: unknown; down?: unknown };
      const title = typeof rec.title === "string" ? rec.title.trim() : "";
      const page = typeof rec.page === "number" && Number.isInteger(rec.page) ? rec.page + 1 : undefined;
      if (title) {
        out.push({
          level: Math.min(6, Math.max(1, level)),
          title: title.slice(0, 160),
          ...(page && page > 0 ? { pageNumber: page } : {}),
        });
      }
      if (rec.down) walk(rec.down, level + 1);
      if (out.length >= 200) break;
    }
  };
  walk(rawOutline, 1);
  return out;
}

function structuredTextHasImages(st: mupdf.StructuredText): boolean {
  try {
    const parsed = JSON.parse(st.asJSON()) as { blocks?: Array<{ type?: string }> };
    return Array.isArray(parsed.blocks) && parsed.blocks.some((b) => b.type === "image");
  } catch {
    return false;
  }
}

function extractAlignedTablesFromPdfText(
  pageText: string,
  pageNumber: number,
  startIndex: number,
): ParsedAttachmentTable[] {
  const lines = pageText.split(/\r?\n/);
  const tables: ParsedAttachmentTable[] = [];
  let block: string[][] = [];

  const flushBlock = () => {
    if (block.length >= 3) {
      const colCounts = block.map((r) => r.length);
      const firstLen = colCounts[0]!;
      if (firstLen >= 2 && colCounts.every((len) => Math.abs(len - firstLen) <= 1)) {
        const tableId = `table_${startIndex + tables.length + 1}`;
        const parsed = inferTableMetaAndRows({
          tableId,
          title: `第 ${pageNumber} 页表格 ${tables.length + 1}`,
          pageNumber,
          grid: block,
        });
        if (parsed) tables.push(parsed);
      }
    }
    block = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushBlock();
      continue;
    }
    const cols = trimmed.split(/\t+|\s{2,}/).map((c) => c.trim()).filter(Boolean);
    if (cols.length >= 2) {
      block.push(cols);
    } else {
      flushBlock();
    }
  }
  flushBlock();
  return tables;
}

export function renderPdfPagePng(
  pdfBuffer: Buffer,
  pageNumber: number,
  maxEdge = PDF_RENDER_MAX_EDGE,
): Buffer {
  const doc = mupdf.Document.openDocument(new Uint8Array(pdfBuffer), "application/pdf");
  const count = doc.countPages();
  if (pageNumber < 1 || pageNumber > count) {
    throw new AttachmentParseError("PARSE_ERROR", `PDF 页码 ${pageNumber} 超出范围（共 ${count} 页）`);
  }
  const page = doc.loadPage(pageNumber - 1);
  const [x0, y0, x1, y1] = page.getBounds();
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  const scale = Math.min(2, Math.max(1, maxEdge / Math.max(width, height)));
  const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  return Buffer.from(pixmap.asPNG());
}

function parsePdfBuffer(buffer: Buffer, fileName: string): ParsedAttachmentResult {
  const headerSlice = buffer.subarray(0, 1024).toString("latin1");
  if (!headerSlice.includes("%PDF-")) {
    throw new AttachmentParseError("PARSE_ERROR", `文件「${fileName}」不是有效的 PDF 文档`, 400);
  }

  let doc: mupdf.Document;
  try {
    doc = mupdf.Document.openDocument(new Uint8Array(buffer), "application/pdf");
  } catch (error) {
    throw new AttachmentParseError(
      "PARSE_ERROR",
      `无法解析 PDF「${fileName}」：${error instanceof Error ? error.message : String(error)}`,
      400,
    );
  }

  if (doc.needsPassword()) {
    throw new AttachmentParseError(
      "ENCRYPTED_PDF",
      `PDF「${fileName}」已加密或受密码保护，请先解除密码后再上传`,
      400,
    );
  }

  const totalPages = doc.countPages();
  if (totalPages <= 0) {
    throw new AttachmentParseError("EMPTY_FILE", `PDF「${fileName}」没有可用页面`, 400);
  }

  const warnings: string[] = [];
  const pagesToParse = Math.min(totalPages, ATTACHMENT_MAX_PDF_PAGES);
  if (totalPages > ATTACHMENT_MAX_PDF_PAGES) {
    warnings.push(`PDF 共 ${totalPages} 页，仅解析前 ${ATTACHMENT_MAX_PDF_PAGES} 页`);
  }

  const outline = extractPdfOutline(doc);
  const segments: Array<{ text: string; pageNumber: number; heading?: string }> = [];
  const tables: ParsedAttachmentTable[] = [];
  const images: ExtractedAttachmentImage[] = [];
  const scannedPages: number[] = [];

  for (let i = 0; i < pagesToParse; i += 1) {
    const pageNumber = i + 1;
    const page = doc.loadPage(i);
    const st = page.toStructuredText("preserve-whitespace");
    const pageText = st.asText().trim();
    const effectiveChars = pageText.replace(/\s+/g, "").length;
    const isScanned = effectiveChars < PDF_SCANNED_MIN_CHARS;
    const hasImageBlock = structuredTextHasImages(st);

    if (isScanned) scannedPages.push(pageNumber);

    const headingForPage = outline
      .filter((item) => item.pageNumber !== undefined && item.pageNumber <= pageNumber)
      .at(-1)?.title;

    if (isScanned || hasImageBlock) {
      if (images.length < ATTACHMENT_MAX_PDF_VISUAL_PAGES) {
        images.push({
          imageId: `page_${pageNumber}`,
          label: isScanned ? `第 ${pageNumber} 页（扫描件）` : `第 ${pageNumber} 页（含图）`,
          mimeType: "image/png",
          extension: "png",
          pageNumber,
          sizeBytes: 0,
          kind: "pdf_page",
        });
      }
    }

    if (pageText) {
      const marker = isScanned
        ? `[第 ${pageNumber} 页文字极少，可能为扫描件，可用 inspect_attachment_image 查看 page_${pageNumber}]`
        : hasImageBlock
          ? `[第 ${pageNumber} 页包含图片/图表，可用 inspect_attachment_image 查看 page_${pageNumber}]`
          : "";
      segments.push({
        text: marker ? `${pageText}\n${marker}` : pageText,
        pageNumber,
        ...(headingForPage ? { heading: headingForPage } : {}),
      });
      if (tables.length < 30) {
        tables.push(...extractAlignedTablesFromPdfText(pageText, pageNumber, tables.length));
      }
    } else {
      segments.push({
        text: `[第 ${pageNumber} 页无文本层，为扫描件或纯图页，可用 inspect_attachment_image 查看 page_${pageNumber}]`,
        pageNumber,
        ...(headingForPage ? { heading: headingForPage } : {}),
      });
    }
  }

  const chunks = chunkTextSegments(segments);
  const charCount = chunks.reduce((sum, c) => sum + c.text.length, 0);

  return {
    fileName,
    fileType: "pdf",
    mimeType: MIME_BY_EXT[".pdf"]!.mimeType,
    sizeBytes: buffer.length,
    pageCount: totalPages,
    charCount,
    tableCount: tables.length,
    imageCount: images.length,
    scannedPages,
    hasVisualContent: images.length > 0 || scannedPages.length > 0,
    outline,
    tables,
    images,
    chunks,
    warnings,
    summary: buildSummary({
      fileName,
      fileType: "pdf",
      pageCount: totalPages,
      charCount,
      tableCount: tables.length,
      imageCount: images.length,
      scannedPages,
      chunks,
    }),
  };
}

function parsePlainTextBuffer(
  buffer: Buffer,
  fileName: string,
  meta: { fileType: "txt" | "md"; mimeType: string },
): ParsedAttachmentResult {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8_192));
  let nulCount = 0;
  for (const byte of sample) {
    if (byte === 0) nulCount += 1;
  }
  if (nulCount > 4) {
    throw new AttachmentParseError("PARSE_ERROR", `文件「${fileName}」包含二进制内容，无法作为文本解析`);
  }

  const text = decodeCsvBuffer(buffer).replace(/\r\n/g, "\n").trim();
  if (!text) {
    throw new AttachmentParseError("EMPTY_FILE", `文件「${fileName}」内容为空`);
  }

  const outline: AttachmentOutlineItem[] = [];
  const segments: Array<{ text: string; heading?: string }> = [];
  let currentHeading: string | undefined;

  if (meta.fileType === "md") {
    const lines = text.split("\n");
    let blockLines: string[] = [];
    const flush = () => {
      const joined = blockLines.join("\n").trim();
      if (joined) segments.push({ text: joined, heading: currentHeading });
      blockLines = [];
    };
    for (const line of lines) {
      const m = line.match(/^(#{1,6})\s+(.+)$/);
      if (m) {
        flush();
        currentHeading = m[2]!.trim().slice(0, 120);
        outline.push({ level: m[1]!.length, title: currentHeading });
      }
      blockLines.push(line);
    }
    flush();
  } else {
    for (const para of text.split(/\n{2,}/)) {
      const trimmed = para.trim();
      if (trimmed) segments.push({ text: trimmed });
    }
  }

  const chunks = chunkTextSegments(segments);
  for (const item of outline) {
    const hit = chunks.find((c) => c.heading === item.title || c.text.includes(item.title));
    if (hit) item.chunkIndex = hit.chunkIndex;
  }

  const charCount = chunks.reduce((sum, c) => sum + c.text.length, 0);
  return {
    fileName,
    fileType: meta.fileType,
    mimeType: meta.mimeType,
    sizeBytes: buffer.length,
    pageCount: 0,
    charCount,
    tableCount: 0,
    imageCount: 0,
    scannedPages: [],
    hasVisualContent: false,
    outline,
    tables: [],
    images: [],
    chunks,
    warnings: [],
    summary: buildSummary({
      fileName,
      fileType: meta.fileType,
      pageCount: 0,
      charCount,
      tableCount: 0,
      imageCount: 0,
      scannedPages: [],
      chunks,
    }),
  };
}

function parseImageAttachmentBuffer(
  buffer: Buffer,
  fileName: string,
  meta: { mimeType: string; ext: string },
): ParsedAttachmentResult {
  validateImageMagic(buffer, meta.mimeType, fileName);
  const dims = parseImageDimensions(buffer, meta.mimeType);
  const image: ExtractedAttachmentImage = {
    imageId: "img_1",
    label: fileName,
    mimeType: meta.mimeType,
    extension: meta.ext,
    ...(dims.width ? { width: dims.width } : {}),
    ...(dims.height ? { height: dims.height } : {}),
    sizeBytes: buffer.length,
    kind: "standalone",
    buffer,
  };
  return {
    fileName,
    fileType: "image",
    mimeType: meta.mimeType,
    sizeBytes: buffer.length,
    pageCount: 0,
    charCount: 0,
    tableCount: 0,
    imageCount: 1,
    scannedPages: [],
    hasVisualContent: true,
    outline: [],
    tables: [],
    images: [image],
    chunks: [],
    warnings: [],
    summary: `图片文件「${fileName}」${dims.width && dims.height ? `（${dims.width}×${dims.height}）` : ""}`,
  };
}

export async function parseAttachmentBuffer(input: {
  fileName: string;
  buffer: Buffer;
}): Promise<ParsedAttachmentResult> {
  const fileName = safeFileName(input.fileName);
  const { buffer } = input;
  if (buffer.length === 0) {
    throw new AttachmentParseError("EMPTY_FILE", `文件「${fileName}」为空`);
  }
  if (buffer.length > ATTACHMENT_MAX_SIZE_BYTES) {
    throw new AttachmentParseError("FILE_TOO_LARGE", `文件「${fileName}」超过 20 MB 上限`, 413);
  }
  const detected = detectAttachmentType(fileName);
  if (detected.fileType === "docx") {
    return parseDocxBuffer(buffer, fileName);
  }
  if (detected.fileType === "pdf") {
    return parsePdfBuffer(buffer, fileName);
  }
  if (detected.fileType === "txt" || detected.fileType === "md") {
    return parsePlainTextBuffer(buffer, fileName, {
      fileType: detected.fileType,
      mimeType: detected.mimeType,
    });
  }
  return parseImageAttachmentBuffer(buffer, fileName, {
    mimeType: detected.mimeType,
    ext: detected.ext,
  });
}

export function toAttachmentImagesMeta(
  images: ExtractedAttachmentImage[],
): AttachmentImageMeta[] {
  return images.map((img) => ({
    imageId: img.imageId,
    label: img.label,
    mimeType: img.mimeType,
    ...(img.pageNumber !== undefined ? { pageNumber: img.pageNumber } : {}),
    ...(img.width !== undefined ? { width: img.width } : {}),
    ...(img.height !== undefined ? { height: img.height } : {}),
    ...(img.sizeBytes > 0 ? { sizeBytes: img.sizeBytes } : {}),
    kind: img.kind,
  }));
}

export function toAttachmentTablesMeta(
  tables: ParsedAttachmentTable[],
): AttachmentTableMeta[] {
  return tables.map((table) => ({
    tableId: table.tableId,
    title: table.title,
    ...(table.pageNumber !== undefined ? { pageNumber: table.pageNumber } : {}),
    rowCount: table.rowCount,
    columns: table.columns,
    sampleRows: table.sampleRows,
  }));
}

function buildSearchTerms(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const rawTokens = normalized
    .split(/[\s,，。；;：:、！？!?()（）[\]{}"'`]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const terms = new Set<string>([normalized, ...rawTokens]);
  for (const token of rawTokens) {
    if (token.length >= 4 && /[\u4e00-\u9fff]/.test(token)) {
      for (let i = 0; i <= token.length - 2; i += 1) {
        terms.add(token.slice(i, i + 2));
      }
    }
  }
  return [...terms];
}

export function searchAttachmentChunks(
  sources: Array<{
    attachmentId: string;
    fileName: string;
    chunks: ParsedAttachmentChunk[];
  }>,
  query: string,
  limit = 8,
): AttachmentSearchHit[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];
  const terms = buildSearchTerms(normalizedQuery);
  const hits: AttachmentSearchHit[] = [];

  for (const source of sources) {
    for (const chunk of source.chunks) {
      const lowerText = chunk.text.toLowerCase();
      const lowerHeading = (chunk.heading ?? "").toLowerCase();
      let score = 0;
      let firstPos = -1;

      const exactIdx = lowerText.indexOf(normalizedQuery);
      if (exactIdx >= 0) {
        score += 10;
        firstPos = exactIdx;
      }
      if (lowerHeading.includes(normalizedQuery)) {
        score += 6;
      }
      for (const term of terms) {
        if (term === normalizedQuery) continue;
        const pos = lowerText.indexOf(term);
        if (pos >= 0) {
          score += term.length >= 3 ? 3 : 1.5;
          if (firstPos < 0 || pos < firstPos) firstPos = pos;
        }
        if (lowerHeading.includes(term)) {
          score += 2;
        }
      }

      if (score <= 0) continue;
      const start = firstPos >= 0 ? Math.max(0, firstPos - 100) : 0;
      const snippetBody = chunk.text.slice(start, start + 320);
      const snippet = `${start > 0 ? "…" : ""}${snippetBody}${start + 320 < chunk.text.length ? "…" : ""}`;
      hits.push({
        attachmentId: source.attachmentId,
        fileName: source.fileName,
        chunkIndex: chunk.chunkIndex,
        ...(chunk.pageNumber !== undefined ? { pageNumber: chunk.pageNumber } : {}),
        ...(chunk.heading ? { heading: chunk.heading } : {}),
        score,
        snippet,
      });
    }
  }

  return hits
    .sort((a, b) => b.score - a.score || a.chunkIndex - b.chunkIndex)
    .slice(0, Math.max(1, limit));
}
