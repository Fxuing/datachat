import { randomUUID } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import type {
  ConversationFileSummary,
  FileTableColumn,
} from "../db/repositories/conversation-files.js";
import type { WorkbookStructureProfile } from "./file-import.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SqliteWritableTable {
  tableName: string;
  columns: FileTableColumn[];
  rows: Array<Array<string | number | null>>;
}

export function assertValidConversationId(conversationId: string): string {
  if (!UUID_RE.test(conversationId)) {
    throw new Error(`非法的会话 ID: ${conversationId}`);
  }
  return conversationId;
}

export function assertValidFileId(fileId: string): string {
  if (!UUID_RE.test(fileId)) {
    throw new Error(`非法的文件 ID: ${fileId}`);
  }
  return fileId;
}

function assertValidFileType(fileType: string): "xlsx" | "csv" {
  if (fileType !== "xlsx" && fileType !== "csv") {
    throw new Error(`非法的文件类型: ${fileType}`);
  }
  return fileType;
}

export function resolveConversationFileDir(dataDir: string, conversationId: string): string {
  assertValidConversationId(conversationId);
  const filesRoot = path.resolve(dataDir, "files");
  const target = path.resolve(filesRoot, conversationId);
  if (!target.startsWith(filesRoot + path.sep)) {
    throw new Error("文件路径越界");
  }
  return target;
}

export function resolveConversationSqlitePath(dataDir: string, conversationId: string): string {
  return path.join(resolveConversationFileDir(dataDir, conversationId), "data.sqlite");
}

export function resolveConversationRawDir(dataDir: string, conversationId: string): string {
  const baseDir = resolveConversationFileDir(dataDir, conversationId);
  const rawDir = path.resolve(baseDir, "raw");
  if (!rawDir.startsWith(baseDir + path.sep)) {
    throw new Error("文件路径越界");
  }
  return rawDir;
}

export function resolveConversationRawFilePath(
  dataDir: string,
  conversationId: string,
  fileId: string,
  fileType: "xlsx" | "csv",
): string {
  const validId = assertValidFileId(fileId);
  const validExt = assertValidFileType(fileType);
  const rawDir = resolveConversationRawDir(dataDir, conversationId);
  const target = path.resolve(rawDir, `${validId}.${validExt}`);
  if (!target.startsWith(rawDir + path.sep)) {
    throw new Error("文件路径越界");
  }
  return target;
}

export function resolveConversationRawProfilePath(
  dataDir: string,
  conversationId: string,
  fileId: string,
): string {
  const validId = assertValidFileId(fileId);
  const rawDir = resolveConversationRawDir(dataDir, conversationId);
  const target = path.resolve(rawDir, `${validId}.profile.json`);
  if (!target.startsWith(rawDir + path.sep)) {
    throw new Error("文件路径越界");
  }
  return target;
}

async function atomicWriteBytes(filePath: string, data: Buffer | string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmpPath, data);
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function writeConversationRawFile(input: {
  dataDir: string;
  conversationId: string;
  fileId: string;
  fileType: "xlsx" | "csv";
  buffer: Buffer;
  profile: WorkbookStructureProfile;
}): Promise<void> {
  const rawPath = resolveConversationRawFilePath(
    input.dataDir,
    input.conversationId,
    input.fileId,
    input.fileType,
  );
  const profilePath = resolveConversationRawProfilePath(
    input.dataDir,
    input.conversationId,
    input.fileId,
  );
  await atomicWriteBytes(rawPath, input.buffer);
  await atomicWriteBytes(profilePath, JSON.stringify(input.profile));
}

export async function readConversationRawFile(
  dataDir: string,
  conversationId: string,
  fileId: string,
  fileType: "xlsx" | "csv",
): Promise<Buffer | null> {
  try {
    const rawPath = resolveConversationRawFilePath(dataDir, conversationId, fileId, fileType);
    return await readFile(rawPath);
  } catch {
    return null;
  }
}

export async function readConversationRawProfile(
  dataDir: string,
  conversationId: string,
  fileId: string,
): Promise<WorkbookStructureProfile | null> {
  try {
    const profilePath = resolveConversationRawProfilePath(dataDir, conversationId, fileId);
    const raw = await readFile(profilePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as WorkbookStructureProfile;
  } catch {
    return null;
  }
}

export async function conversationRawFileExists(
  dataDir: string,
  conversationId: string,
  fileId: string,
  fileType: "xlsx" | "csv",
): Promise<boolean> {
  try {
    const rawPath = resolveConversationRawFilePath(dataDir, conversationId, fileId, fileType);
    await access(rawPath);
    return true;
  } catch {
    return false;
  }
}

export async function removeConversationRawFile(
  dataDir: string,
  conversationId: string,
  fileId: string,
  fileType: "xlsx" | "csv",
): Promise<void> {
  const rawPath = resolveConversationRawFilePath(dataDir, conversationId, fileId, fileType);
  const profilePath = resolveConversationRawProfilePath(dataDir, conversationId, fileId);
  await Promise.all([
    rm(rawPath, { force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined),
    rm(profilePath, { force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined),
  ]);
}

export async function enrichConversationFileSummaries(
  dataDir: string,
  files: ConversationFileSummary[],
): Promise<ConversationFileSummary[]> {
  return Promise.all(
    files.map(async (file) => {
      const [hasRawFile, profile] = await Promise.all([
        conversationRawFileExists(dataDir, file.conversationId, file.id, file.fileType),
        readConversationRawProfile(dataDir, file.conversationId, file.id),
      ]);
      return {
        ...file,
        hasRawFile,
        ...(profile
          ? {
              complexity: profile.complexity,
              complexityReasons: profile.complexityReasons,
            }
          : {}),
      };
    }),
  );
}

export function quoteSqliteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function sqliteColumnAffinity(type: FileTableColumn["type"]): "INTEGER" | "REAL" | "TEXT" {
  if (type === "INTEGER") return "INTEGER";
  if (type === "REAL") return "REAL";
  return "TEXT";
}

function normalizeSqliteBindValue(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function insertTablesInTransaction(
  db: Database.Database,
  tables: SqliteWritableTable[],
): void {
  const writeAll = db.transaction((items: SqliteWritableTable[]) => {
    for (const table of items) {
      if (table.columns.length === 0) continue;
      const quotedTable = quoteSqliteIdent(table.tableName);
      const colDefs = table.columns
        .map((column) => `${quoteSqliteIdent(column.name)} ${sqliteColumnAffinity(column.type)}`)
        .join(", ");
      db.exec(`CREATE TABLE ${quotedTable} (${colDefs})`);

      if (table.rows.length === 0) continue;
      const colNames = table.columns.map((column) => quoteSqliteIdent(column.name)).join(", ");
      const placeholders = table.columns.map(() => "?").join(", ");
      const insertStmt = db.prepare(
        `INSERT INTO ${quotedTable} (${colNames}) VALUES (${placeholders})`,
      );
      for (const row of table.rows) {
        const bound = new Array<string | number | null>(table.columns.length);
        for (let i = 0; i < table.columns.length; i += 1) {
          bound[i] = normalizeSqliteBindValue(row[i]);
        }
        insertStmt.run(...bound);
      }
    }
  });
  writeAll(tables);
}

/**
 * Write parsed tables into an isolated per-conversation SQLite database.
 * Uses DELETE journal mode so subsequent read-only worker connections never need
 * write access for WAL `-shm` sidecar creation.
 */
export async function writeTablesToSqlite(
  sqlitePath: string,
  tables: SqliteWritableTable[],
  options: { mode: "create" | "append" },
): Promise<void> {
  const dir = path.dirname(sqlitePath);
  await mkdir(dir, { recursive: true });

  if (options.mode === "create") {
    const tmpPath = `${sqlitePath}.${process.pid}.${Date.now()}.tmp`;
    let db: Database.Database | undefined;
    try {
      db = new Database(tmpPath);
      db.pragma("journal_mode = DELETE");
      db.pragma("synchronous = OFF");
      insertTablesInTransaction(db, tables);
      db.close();
      db = undefined;
      await rename(tmpPath, sqlitePath);
    } catch (error) {
      if (db) {
        try {
          db.close();
        } catch {
          // ignore close error during cleanup
        }
      }
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }
    return;
  }

  // Append mode requires the existing conversation database file.
  await access(sqlitePath);
  let db: Database.Database | undefined;
  try {
    db = new Database(sqlitePath, { fileMustExist: true });
    db.pragma("journal_mode = DELETE");
    db.pragma("busy_timeout = 5000");
    insertTablesInTransaction(db, tables);
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
  }
}

export async function removeConversationFileDir(
  dataDir: string,
  conversationId: string,
): Promise<void> {
  if (!UUID_RE.test(conversationId)) return;
  const dir = resolveConversationFileDir(dataDir, conversationId);
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

export async function conversationFileBytes(
  dataDir: string,
  conversationId: string,
): Promise<number> {
  if (!UUID_RE.test(conversationId)) return 0;
  let total = 0;
  try {
    const sqlitePath = resolveConversationSqlitePath(dataDir, conversationId);
    total += (await stat(sqlitePath)).size;
  } catch {
    // ignore missing sqlite
  }
  try {
    const rawDir = resolveConversationRawDir(dataDir, conversationId);
    const entries = await readdir(rawDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      try {
        total += (await stat(path.join(rawDir, entry.name))).size;
      } catch {
        // ignore disappearing files
      }
    }
  } catch {
    // ignore missing raw dir
  }
  return total;
}

export async function sqliteFileExists(sqlitePath: string): Promise<boolean> {
  try {
    await access(sqlitePath);
    return true;
  } catch {
    return false;
  }
}

export function resolveDatasetDir(dataDir: string, datasetId: string): string {
  if (!UUID_RE.test(datasetId)) {
    throw new Error(`非法的数据集 ID: ${datasetId}`);
  }
  const datasetsRoot = path.resolve(dataDir, "datasets");
  const target = path.resolve(datasetsRoot, datasetId);
  if (!target.startsWith(datasetsRoot + path.sep)) {
    throw new Error("文件路径越界");
  }
  return target;
}

export function resolveDatasetSqlitePath(dataDir: string, datasetId: string): string {
  return path.join(resolveDatasetDir(dataDir, datasetId), "data.sqlite");
}

export function resolveDatasetRawDir(dataDir: string, datasetId: string): string {
  const baseDir = resolveDatasetDir(dataDir, datasetId);
  const rawDir = path.resolve(baseDir, "raw");
  if (!rawDir.startsWith(baseDir + path.sep)) {
    throw new Error("文件路径越界");
  }
  return rawDir;
}

interface DatasetRawIndexItem {
  fileId: string;
  fileName: string;
  fileType: "xlsx" | "csv";
  sizeBytes: number;
  hasProfile: boolean;
}

export async function copyConversationRawFilesToDataset(input: {
  dataDir: string;
  conversationId: string;
  datasetId: string;
  files: Array<{ id: string; fileName: string; fileType: "xlsx" | "csv"; sizeBytes: number }>;
}): Promise<void> {
  const datasetRawDir = resolveDatasetRawDir(input.dataDir, input.datasetId);
  const indexItems: DatasetRawIndexItem[] = [];

  for (const file of input.files) {
    const validId = assertValidFileId(file.id);
    const validExt = assertValidFileType(file.fileType);
    const srcRaw = resolveConversationRawFilePath(
      input.dataDir,
      input.conversationId,
      validId,
      validExt,
    );
    if (!(await sqliteFileExists(srcRaw))) continue;
    await mkdir(datasetRawDir, { recursive: true });
    const destRaw = path.join(datasetRawDir, `${validId}.${validExt}`);
    await copyFile(srcRaw, destRaw);

    const srcProfile = resolveConversationRawProfilePath(
      input.dataDir,
      input.conversationId,
      validId,
    );
    let hasProfile = false;
    if (await sqliteFileExists(srcProfile)) {
      await copyFile(srcProfile, path.join(datasetRawDir, `${validId}.profile.json`));
      hasProfile = true;
    }
    indexItems.push({
      fileId: validId,
      fileName: file.fileName,
      fileType: validExt,
      sizeBytes: file.sizeBytes,
      hasProfile,
    });
  }

  if (indexItems.length > 0) {
    await atomicWriteBytes(path.join(datasetRawDir, "index.json"), JSON.stringify(indexItems));
  }
}

export async function copyDatasetRawFilesToConversation(input: {
  dataDir: string;
  datasetId: string;
  conversationId: string;
  primaryFileId: string;
}): Promise<{
  primaryHasRaw: boolean;
  extraFiles: Array<{ fileId: string; fileName: string; fileType: "xlsx" | "csv"; sizeBytes: number }>;
}> {
  const datasetRawDir = resolveDatasetRawDir(input.dataDir, input.datasetId);
  const indexPath = path.join(datasetRawDir, "index.json");
  let indexItems: DatasetRawIndexItem[];
  try {
    const raw = await readFile(indexPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { primaryHasRaw: false, extraFiles: [] };
    indexItems = parsed as DatasetRawIndexItem[];
  } catch {
    return { primaryHasRaw: false, extraFiles: [] };
  }

  let primaryHasRaw = false;
  const extraFiles: Array<{
    fileId: string;
    fileName: string;
    fileType: "xlsx" | "csv";
    sizeBytes: number;
  }> = [];

  for (let i = 0; i < indexItems.length; i += 1) {
    const item = indexItems[i];
    if (!item || !UUID_RE.test(item.fileId)) continue;
    if (item.fileType !== "xlsx" && item.fileType !== "csv") continue;
    const srcRaw = path.join(datasetRawDir, `${item.fileId}.${item.fileType}`);
    if (!(await sqliteFileExists(srcRaw))) continue;

    const targetFileId = i === 0 ? assertValidFileId(input.primaryFileId) : randomUUID();
    const destRaw = resolveConversationRawFilePath(
      input.dataDir,
      input.conversationId,
      targetFileId,
      item.fileType,
    );
    await mkdir(path.dirname(destRaw), { recursive: true });
    await copyFile(srcRaw, destRaw);

    if (item.hasProfile) {
      const srcProfile = path.join(datasetRawDir, `${item.fileId}.profile.json`);
      if (await sqliteFileExists(srcProfile)) {
        const destProfile = resolveConversationRawProfilePath(
          input.dataDir,
          input.conversationId,
          targetFileId,
        );
        await copyFile(srcProfile, destProfile);
      }
    }

    if (i === 0) {
      primaryHasRaw = true;
    } else {
      extraFiles.push({
        fileId: targetFileId,
        fileName: item.fileName,
        fileType: item.fileType,
        sizeBytes: item.sizeBytes,
      });
    }
  }

  return { primaryHasRaw, extraFiles };
}

/** Atomically copy a SQLite database file to a new destination path. */
export async function copySqliteFile(srcPath: string, destPath: string): Promise<number> {
  await access(srcPath);
  const dir = path.dirname(destPath);
  await mkdir(dir, { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await copyFile(srcPath, tmpPath);
    await rename(tmpPath, destPath);
    return (await stat(destPath)).size;
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function removeDatasetDir(dataDir: string, datasetId: string): Promise<void> {
  if (!UUID_RE.test(datasetId)) return;
  const dir = resolveDatasetDir(dataDir, datasetId);
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}
