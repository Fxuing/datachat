import { createHash } from "node:crypto";
import path from "node:path";
import zlib from "node:zlib";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

export const SKILL_MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const SKILL_MAX_EXTRACTED_BYTES = 10 * 1024 * 1024; // 10 MB
export const SKILL_MAX_FILES = 100; // auxiliary files excluding SKILL.md
export const SKILL_MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
export const SKILL_MAX_TEXT_EDIT_BYTES = 256 * 1024; // 256 KB
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const SKILL_MAX_DESCRIPTION_LENGTH = 500;
export const SKILL_MAX_CONTENT_LENGTH = 20_000;

export class SkillArchiveError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = "SkillArchiveError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ParsedSkillFile {
  relPath: string;
  content: Buffer;
  sizeBytes: number;
  isText: boolean;
  isScript: boolean;
  sha256: string;
}

export interface ParsedSkillPackage {
  suggestedName: string;
  nameValid: boolean;
  description: string;
  rawSkillMd: string;
  skillMdLength: number;
  files: ParsedSkillFile[];
  totalBytes: number;
  scriptCount: number;
  binaryCount: number;
  warnings: string[];
}

interface RawZipEntry {
  name: string;
  data: Buffer;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function isScriptRelPath(relPath: string): boolean {
  return relPath.startsWith("scripts/");
}

export function isExecutablePythonScriptPath(relPath: string): boolean {
  return isScriptRelPath(relPath) && relPath.toLowerCase().endsWith(".py");
}

export function isTextBuffer(buf: Buffer): boolean {
  const sample = buf.subarray(0, 8192);
  if (sample.includes(0)) return false;
  try {
    utf8Decoder.decode(buf);
    return true;
  } catch {
    return false;
  }
}

export function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validatePathSegments(raw: string): string {
  const unified = raw.replace(/\\/g, "/").replace(/^\.\//, "");
  if (
    !unified ||
    unified.endsWith("/") ||
    unified.startsWith("/") ||
    /^[a-zA-Z]:/.test(unified) ||
    hasControlChars(unified)
  ) {
    throw new SkillArchiveError("INVALID_PATH", `非法文件路径：${raw}`, 400);
  }
  const normalized = path.posix.normalize(unified);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new SkillArchiveError("INVALID_PATH", `文件路径不允许包含路径穿越：${raw}`, 400);
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new SkillArchiveError("INVALID_PATH", `非法文件路径：${raw}`, 400);
  }
  if (normalized.length > 240) {
    throw new SkillArchiveError("INVALID_PATH", `文件路径过长（最多 240 字符）：${raw}`, 400);
  }
  if (segments[0] === ".git") {
    throw new SkillArchiveError("INVALID_PATH", `不允许包含 .git 目录：${raw}`, 400);
  }
  return normalized;
}

export function normalizeSkillRelPath(raw: string): string {
  const normalized = validatePathSegments(raw.trim());
  if (normalized.toLowerCase() === "skill.md") {
    throw new SkillArchiveError("INVALID_PATH", "SKILL.md 需通过主文档编辑器管理", 400);
  }
  return normalized;
}

export function suggestSkillName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function isIgnoredOsEntry(entryPath: string): boolean {
  const segments = entryPath.split("/");
  if (segments[0] === "__MACOSX" || segments[0] === ".git") return true;
  const base = segments[segments.length - 1] ?? "";
  return base === ".DS_Store" || base === "Thumbs.db" || base.startsWith("._");
}

function normalizeArchiveEntryPath(rawName: string): string | null {
  const unified = rawName.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!unified || unified.endsWith("/")) return null;
  if (
    unified.startsWith("/") ||
    /^[a-zA-Z]:/.test(unified) ||
    hasControlChars(unified)
  ) {
    throw new SkillArchiveError("INVALID_ARCHIVE", `技能包包含非法路径：${rawName}`, 400);
  }
  const normalized = path.posix.normalize(unified);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new SkillArchiveError("INVALID_ARCHIVE", `技能包包含路径穿越条目：${rawName}`, 400);
  }
  return normalized;
}

function extractZipEntries(zipBuf: Buffer): RawZipEntry[] {
  const minEocd = 22;
  if (zipBuf.length < minEocd) {
    throw new SkillArchiveError("INVALID_ARCHIVE", "无效的 ZIP 文件", 400);
  }
  const searchStart = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - minEocd; i >= searchStart; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new SkillArchiveError("INVALID_ARCHIVE", "无效的 ZIP 文件（未找到中央目录）", 400);
  }

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  // Allow extra directory/OS junk entries before filtering, while bounding against ZIP bombs.
  if (entryCount > SKILL_MAX_FILES * 8) {
    throw new SkillArchiveError(
      "ARCHIVE_TOO_LARGE",
      `技能包条目数量过多（最多允许 ${SKILL_MAX_FILES} 个附带文件）`,
      413,
    );
  }

  const entries: RawZipEntry[] = [];
  let cursor = centralDirOffset;
  let totalBytes = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new SkillArchiveError("INVALID_ARCHIVE", "ZIP 中央目录损坏", 400);
    }
    const compressionMethod = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const externalAttr = zipBuf.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const rawName = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new SkillArchiveError("INVALID_ARCHIVE", "技能包不允许包含符号链接", 400);
    }

    const normalized = normalizeArchiveEntryPath(rawName);
    if (!normalized) continue;

    if (
      localHeaderOffset + 30 > zipBuf.length ||
      zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new SkillArchiveError("INVALID_ARCHIVE", `ZIP 条目损坏：${rawName}`, 400);
    }
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuf.length) {
      throw new SkillArchiveError("INVALID_ARCHIVE", `ZIP 条目截断：${rawName}`, 400);
    }
    if (totalBytes + uncompressedSize > SKILL_MAX_EXTRACTED_BYTES) {
      throw new SkillArchiveError("ARCHIVE_TOO_LARGE", "技能包解压后体积超过 10 MB 上限", 413);
    }

    const compressed = zipBuf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (compressionMethod === 0) {
      data = Buffer.from(compressed);
    } else if (compressionMethod === 8) {
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: SKILL_MAX_EXTRACTED_BYTES });
      } catch {
        throw new SkillArchiveError("INVALID_ARCHIVE", `ZIP 条目解压失败：${rawName}`, 400);
      }
    } else {
      throw new SkillArchiveError(
        "INVALID_ARCHIVE",
        `不支持的 ZIP 压缩方式（method=${compressionMethod}），请使用标准 Deflate/Store 压缩`,
        400,
      );
    }

    totalBytes += data.length;
    if (totalBytes > SKILL_MAX_EXTRACTED_BYTES) {
      throw new SkillArchiveError("ARCHIVE_TOO_LARGE", "技能包解压后体积超过 10 MB 上限", 413);
    }

    entries.push({ name: normalized, data });
  }

  return entries;
}

function stripCommonRootDir(entries: RawZipEntry[]): {
  entries: RawZipEntry[];
  rootDirName: string | null;
} {
  if (entries.length === 0) return { entries, rootDirName: null };
  const firstSlash = entries[0]!.name.indexOf("/");
  if (firstSlash <= 0) return { entries, rootDirName: null };
  const dirName = entries[0]!.name.slice(0, firstSlash);
  const prefix = `${dirName}/`;
  if (entries.every((e) => e.name.startsWith(prefix) && e.name.length > prefix.length)) {
    return {
      entries: entries.map((e) => ({ ...e, name: e.name.slice(prefix.length) })),
      rootDirName: dirName,
    };
  }
  return { entries, rootDirName: null };
}

export function parseSkillArchive(buffer: Buffer, fileName: string): ParsedSkillPackage {
  if (buffer.length === 0) {
    throw new SkillArchiveError("INVALID_ARCHIVE", "上传的文件为空", 400);
  }
  if (buffer.length > SKILL_MAX_UPLOAD_BYTES) {
    throw new SkillArchiveError("ARCHIVE_TOO_LARGE", "技能包大小不能超过 5 MB", 413);
  }

  const trimmedName = fileName.trim();
  const lowerName = trimmedName.toLowerCase();
  if (!lowerName.endsWith(".zip") && !lowerName.endsWith(".skill")) {
    throw new SkillArchiveError(
      "UNSUPPORTED_FORMAT",
      "仅支持上传 .zip 或 .skill 格式的技能包",
      400,
    );
  }

  const rawEntries = extractZipEntries(buffer);
  // Filter macOS/Windows OS metadata BEFORE stripping a common root dir, otherwise
  // `__MACOSX/...` or `.DS_Store` prevents unwrapping the top-level skill folder.
  const filteredEntries = rawEntries.filter((entry) => !isIgnoredOsEntry(entry.name));
  if (filteredEntries.length === 0) {
    throw new SkillArchiveError("INVALID_ARCHIVE", "技能包不包含任何有效文件", 400);
  }

  const { entries, rootDirName } = stripCommonRootDir(filteredEntries);

  const seenLower = new Set<string>();
  for (const entry of entries) {
    const key = entry.name.toLowerCase();
    if (seenLower.has(key)) {
      throw new SkillArchiveError(
        "INVALID_ARCHIVE",
        `技能包包含大小写冲突的文件路径：${entry.name}`,
        400,
      );
    }
    seenLower.add(key);
  }

  const skillMdEntry =
    entries.find((entry) => entry.name === "SKILL.md") ??
    entries.find((entry) => entry.name.toLowerCase() === "skill.md");
  if (!skillMdEntry) {
    throw new SkillArchiveError(
      "MISSING_SKILL_MD",
      "技能包根目录缺少 SKILL.md（支持直接打包文件或包含单个顶层目录）",
      400,
    );
  }
  if (!isTextBuffer(skillMdEntry.data)) {
    throw new SkillArchiveError("INVALID_ARCHIVE", "SKILL.md 必须是有效的 UTF-8 文本", 400);
  }
  const rawSkillMd = skillMdEntry.data.toString("utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!rawSkillMd.trim()) {
    throw new SkillArchiveError("VALIDATION", "SKILL.md 内容不能为空", 400);
  }
  if (rawSkillMd.length > SKILL_MAX_CONTENT_LENGTH) {
    throw new SkillArchiveError(
      "VALIDATION",
      `SKILL.md 内容最多 ${SKILL_MAX_CONTENT_LENGTH} 个字符，请将补充文档拆分到 references/ 目录中`,
      400,
    );
  }

  let frontmatterName: string | null = null;
  let description = "";
  try {
    const parsed = parseFrontmatter<{ name?: unknown; description?: unknown }>(rawSkillMd);
    if (typeof parsed.frontmatter.name === "string" && parsed.frontmatter.name.trim()) {
      frontmatterName = parsed.frontmatter.name.trim();
    }
    if (typeof parsed.frontmatter.description === "string") {
      description = parsed.frontmatter.description.trim();
    }
  } catch {
    throw new SkillArchiveError("VALIDATION", "SKILL.md 的 frontmatter 不是合法 YAML", 400);
  }

  const fileStem = path.posix.basename(trimmedName).replace(/\.(zip|skill)$/i, "");
  const suggestedName = suggestSkillName(frontmatterName ?? rootDirName ?? fileStem);
  const nameValid = SKILL_NAME_PATTERN.test(suggestedName);

  const auxEntries = entries.filter((entry) => entry !== skillMdEntry);
  if (auxEntries.length > SKILL_MAX_FILES) {
    throw new SkillArchiveError(
      "ARCHIVE_TOO_LARGE",
      `技能包附带文件数量超过上限（最多 ${SKILL_MAX_FILES} 个文件）`,
      413,
    );
  }

  const files: ParsedSkillFile[] = [];
  let totalBytes = Buffer.byteLength(rawSkillMd, "utf8");
  let scriptCount = 0;
  let binaryCount = 0;

  for (const entry of auxEntries) {
    const relPath = normalizeSkillRelPath(entry.name);
    const sizeBytes = entry.data.length;
    if (sizeBytes > SKILL_MAX_SINGLE_FILE_BYTES) {
      throw new SkillArchiveError(
        "ARCHIVE_TOO_LARGE",
        `单个文件「${relPath}」大小超过 2 MB 上限`,
        413,
      );
    }
    const isText = isTextBuffer(entry.data);
    const isScript = isScriptRelPath(relPath);
    if (isScript) scriptCount += 1;
    if (!isText) binaryCount += 1;
    totalBytes += sizeBytes;
    files.push({
      relPath,
      content: entry.data,
      sizeBytes,
      isText,
      isScript,
      sha256: sha256Hex(entry.data),
    });
  }

  files.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const warnings: string[] = [];
  if (scriptCount > 0) {
    warnings.push(
      `技能包包含 ${scriptCount} 个脚本文件（scripts/）。当前版本仅保存并供 Agent 只读查阅，不会自动执行。`,
    );
  }
  if (binaryCount > 0) {
    warnings.push("技能包包含二进制文件，将随技能包保存但不支持在线文本编辑。");
  }

  return {
    suggestedName,
    nameValid,
    description,
    rawSkillMd,
    skillMdLength: rawSkillMd.length,
    files,
    totalBytes,
    scriptCount,
    binaryCount,
    warnings,
  };
}
