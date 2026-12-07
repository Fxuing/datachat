import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt } from "drizzle-orm";
import type { Db } from "../client.js";
import { conversationAttachments, runAttachments } from "../schema.js";

export type AttachmentFileType = "docx" | "pdf" | "txt" | "md" | "image";
export type AttachmentStatus = "ready" | "error";

export interface AttachmentOutlineItem {
  level: number;
  title: string;
  pageNumber?: number;
  chunkIndex?: number;
}

export interface AttachmentTableColumnMeta {
  name: string;
  type: "string" | "number";
}

export interface AttachmentTableMeta {
  tableId: string;
  title: string;
  pageNumber?: number;
  rowCount: number;
  columns: AttachmentTableColumnMeta[];
  sampleRows: Array<Array<string | number | null>>;
}

export interface AttachmentImageMeta {
  imageId: string;
  label: string;
  mimeType: string;
  pageNumber?: number;
  width?: number;
  height?: number;
  sizeBytes?: number;
  kind: "embedded" | "pdf_page" | "standalone";
}

export type ConversationAttachmentRow = typeof conversationAttachments.$inferSelect;

export interface ConversationAttachmentSummary {
  id: string;
  conversationId: string | null;
  fileName: string;
  fileType: AttachmentFileType;
  mimeType: string;
  sizeBytes: number;
  status: AttachmentStatus;
  pageCount: number;
  charCount: number;
  tableCount: number;
  imageCount: number;
  scannedPages: number[];
  hasVisualContent: boolean;
  outline: AttachmentOutlineItem[];
  tables: AttachmentTableMeta[];
  images: AttachmentImageMeta[];
  warnings: string[];
  summary: string | null;
  error: string | null;
  createdAt: number;
}

export interface InsertConversationAttachmentInput {
  id?: string;
  conversationId?: string | null;
  userId: string;
  fileName: string;
  fileType: AttachmentFileType;
  mimeType: string;
  sizeBytes: number;
  status?: AttachmentStatus;
  pageCount?: number;
  charCount?: number;
  tableCount?: number;
  imageCount?: number;
  scannedPages?: number[];
  hasVisualContent?: boolean;
  outline?: AttachmentOutlineItem[];
  tables?: AttachmentTableMeta[];
  images?: AttachmentImageMeta[];
  warnings?: string[];
  summary?: string | null;
  error?: string | null;
  createdAt?: number;
}

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function toConversationAttachmentSummary(
  row: ConversationAttachmentRow,
): ConversationAttachmentSummary {
  return {
    id: row.id,
    conversationId: row.conversationId,
    fileName: row.fileName,
    fileType: row.fileType,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    pageCount: row.pageCount,
    charCount: row.charCount,
    tableCount: row.tableCount,
    imageCount: row.imageCount,
    scannedPages: parseJsonArray<number>(row.scannedPagesJson),
    hasVisualContent: row.hasVisualContent === 1,
    outline: parseJsonArray<AttachmentOutlineItem>(row.outlineJson),
    tables: parseJsonArray<AttachmentTableMeta>(row.tablesMetaJson),
    images: parseJsonArray<AttachmentImageMeta>(row.imagesMetaJson),
    warnings: parseJsonArray<string>(row.warningsJson),
    summary: row.summary,
    error: row.error,
    createdAt: row.createdAt,
  };
}

export function insertConversationAttachment(
  db: Db,
  input: InsertConversationAttachmentInput,
): ConversationAttachmentRow {
  return db
    .insert(conversationAttachments)
    .values({
      id: input.id ?? randomUUID(),
      conversationId: input.conversationId ?? null,
      userId: input.userId,
      fileName: input.fileName,
      fileType: input.fileType,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      status: input.status ?? "ready",
      pageCount: input.pageCount ?? 0,
      charCount: input.charCount ?? 0,
      tableCount: input.tableCount ?? 0,
      imageCount: input.imageCount ?? 0,
      scannedPagesJson: JSON.stringify(input.scannedPages ?? []),
      hasVisualContent: input.hasVisualContent ? 1 : 0,
      outlineJson: JSON.stringify(input.outline ?? []),
      tablesMetaJson: JSON.stringify(input.tables ?? []),
      imagesMetaJson: JSON.stringify(input.images ?? []),
      warningsJson: JSON.stringify(input.warnings ?? []),
      summary: input.summary ?? null,
      error: input.error ?? null,
      createdAt: input.createdAt ?? Date.now(),
    })
    .returning()
    .get();
}

export function findOwnedAttachment(
  db: Db,
  id: string,
  userId: string,
): ConversationAttachmentRow | undefined {
  return db
    .select()
    .from(conversationAttachments)
    .where(and(eq(conversationAttachments.id, id), eq(conversationAttachments.userId, userId)))
    .get();
}

export function findConversationAttachment(
  db: Db,
  id: string,
  conversationId: string,
  userId: string,
): ConversationAttachmentRow | undefined {
  return db
    .select()
    .from(conversationAttachments)
    .where(
      and(
        eq(conversationAttachments.id, id),
        eq(conversationAttachments.conversationId, conversationId),
        eq(conversationAttachments.userId, userId),
      ),
    )
    .get();
}

export function listConversationAttachments(
  db: Db,
  conversationId: string,
): ConversationAttachmentSummary[] {
  return db
    .select()
    .from(conversationAttachments)
    .where(eq(conversationAttachments.conversationId, conversationId))
    .orderBy(asc(conversationAttachments.createdAt), asc(conversationAttachments.id))
    .all()
    .map(toConversationAttachmentSummary);
}

export function listAttachmentsByIds(
  db: Db,
  ids: readonly string[],
  userId: string,
): ConversationAttachmentRow[] {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(conversationAttachments)
    .where(
      and(
        inArray(conversationAttachments.id, [...ids]),
        eq(conversationAttachments.userId, userId),
      ),
    )
    .all();
}

export function bindAttachmentsToConversation(
  db: Db,
  ids: readonly string[],
  conversationId: string,
  userId: string,
): void {
  if (ids.length === 0) return;
  db.update(conversationAttachments)
    .set({ conversationId })
    .where(
      and(
        inArray(conversationAttachments.id, [...ids]),
        eq(conversationAttachments.userId, userId),
        isNull(conversationAttachments.conversationId),
      ),
    )
    .run();
}

export function linkRunAttachments(
  db: Db,
  runId: string,
  attachmentIds: readonly string[],
  now = Date.now(),
): void {
  if (attachmentIds.length === 0) return;
  const unique = [...new Set(attachmentIds)];
  for (const attachmentId of unique) {
    db.insert(runAttachments)
      .values({ runId, attachmentId, createdAt: now })
      .onConflictDoNothing()
      .run();
  }
}

export function listRunAttachmentIds(db: Db, runId: string): string[] {
  return db
    .select({ attachmentId: runAttachments.attachmentId })
    .from(runAttachments)
    .where(eq(runAttachments.runId, runId))
    .orderBy(asc(runAttachments.createdAt), asc(runAttachments.attachmentId))
    .all()
    .map((row) => row.attachmentId);
}

export function listRunAttachments(db: Db, runId: string): ConversationAttachmentSummary[] {
  const rows = db
    .select({ attachment: conversationAttachments })
    .from(runAttachments)
    .innerJoin(
      conversationAttachments,
      eq(runAttachments.attachmentId, conversationAttachments.id),
    )
    .where(eq(runAttachments.runId, runId))
    .orderBy(asc(runAttachments.createdAt), asc(conversationAttachments.id))
    .all();
  return rows.map((row) => toConversationAttachmentSummary(row.attachment));
}

export function deleteAttachmentRow(db: Db, id: string, userId: string): void {
  db.transaction((tx) => {
    tx.delete(runAttachments).where(eq(runAttachments.attachmentId, id)).run();
    tx.delete(conversationAttachments)
      .where(and(eq(conversationAttachments.id, id), eq(conversationAttachments.userId, userId)))
      .run();
  });
}

export function listConversationAttachmentIds(db: Db, conversationId: string): string[] {
  return db
    .select({ id: conversationAttachments.id })
    .from(conversationAttachments)
    .where(eq(conversationAttachments.conversationId, conversationId))
    .all()
    .map((row) => row.id);
}

export function listExpiredDraftAttachmentIds(db: Db, cutoffMs: number): string[] {
  return db
    .select({ id: conversationAttachments.id })
    .from(conversationAttachments)
    .where(
      and(
        isNull(conversationAttachments.conversationId),
        lt(conversationAttachments.createdAt, cutoffMs),
      ),
    )
    .all()
    .map((row) => row.id);
}

export function deleteDraftAttachmentsByIds(db: Db, ids: readonly string[]): void {
  if (ids.length === 0) return;
  db.transaction((tx) => {
    tx.delete(runAttachments).where(inArray(runAttachments.attachmentId, [...ids])).run();
    tx.delete(conversationAttachments)
      .where(
        and(
          inArray(conversationAttachments.id, [...ids]),
          isNull(conversationAttachments.conversationId),
        ),
      )
      .run();
  });
}
