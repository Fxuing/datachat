import { randomUUID } from "node:crypto";
import type { FeedbackCategory, FeedbackStatus } from "@datachat/shared";
import { and, asc, desc, eq, inArray, ne, or, isNull, sql, type SQL } from "drizzle-orm";
import type { Db } from "../client.js";
import {
  userFeedback,
  userFeedbackAttachments,
  userFeedbackMessages,
  users,
} from "../schema.js";

export type FeedbackRow = typeof userFeedback.$inferSelect;
export type FeedbackMessageRow = typeof userFeedbackMessages.$inferSelect;
export type FeedbackAttachmentRow = typeof userFeedbackAttachments.$inferSelect;

export interface FeedbackAttachmentInput {
  id: string;
  uploaderUserId: string;
  fileName: string;
  storageExt: string;
  mimeType: string;
  isImage: boolean;
  sizeBytes: number;
  sha256: string;
}

export interface FeedbackAttachmentView {
  id: string;
  fileName: string;
  mimeType: string;
  isImage: boolean;
  sizeBytes: number;
  createdAt: number;
}

export interface FeedbackMessageView {
  id: string;
  feedbackId: string;
  authorUserId: string | null;
  authorRole: "user" | "admin";
  authorName: string;
  content: string;
  attachments: FeedbackAttachmentView[];
  createdAt: number;
}

export interface FeedbackSummaryView {
  id: string;
  userId: string;
  category: FeedbackCategory;
  title: string;
  status: FeedbackStatus;
  messageCount: number;
  attachmentCount: number;
  hasUnreadReply: boolean;
  lastMessageAt: number;
  lastAdminReplyAt: number | null;
  lastUserMessageAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface AdminFeedbackSummaryView extends FeedbackSummaryView {
  username: string;
  displayName: string | null;
  hasUnreadForAdmin: boolean;
}

export interface FeedbackDetailView extends FeedbackSummaryView {
  messages: FeedbackMessageView[];
}

export interface AdminFeedbackDetailView extends AdminFeedbackSummaryView {
  messages: FeedbackMessageView[];
}

export interface AdminFeedbackStats {
  open: number;
  inProgress: number;
  resolved: number;
  closed: number;
  unread: number;
}

export class FeedbackClosedError extends Error {
  readonly code = "FEEDBACK_CLOSED";
  constructor() {
    super("该反馈已关闭，无法继续补充留言");
    this.name = "FeedbackClosedError";
  }
}

export class FeedbackAttachmentLimitError extends Error {
  readonly code = "TOO_MANY_FILES";
  constructor(readonly maxPerTicket: number) {
    super(`单个反馈最多上传 ${maxPerTicket} 个附件`);
    this.name = "FeedbackAttachmentLimitError";
  }
}

export class FeedbackNotFoundError extends Error {
  readonly code = "NOT_FOUND";
  constructor() {
    super("反馈不存在");
    this.name = "FeedbackNotFoundError";
  }
}

function toAttachmentView(row: FeedbackAttachmentRow): FeedbackAttachmentView {
  return {
    id: row.id,
    fileName: row.fileName,
    mimeType: row.mimeType,
    isImage: row.isImage === 1,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt,
  };
}

function countAttachmentsByFeedbackIds(db: Db, feedbackIds: string[]): Map<string, number> {
  if (feedbackIds.length === 0) return new Map();
  const rows = db
    .select({
      feedbackId: userFeedbackAttachments.feedbackId,
      count: sql<number>`count(*)`,
    })
    .from(userFeedbackAttachments)
    .where(inArray(userFeedbackAttachments.feedbackId, feedbackIds))
    .groupBy(userFeedbackAttachments.feedbackId)
    .all();
  return new Map(rows.map((r) => [r.feedbackId, Number(r.count)]));
}

function loadMessagesWithAttachments(db: Db, feedbackId: string): FeedbackMessageView[] {
  const messageRows = db
    .select({
      id: userFeedbackMessages.id,
      feedbackId: userFeedbackMessages.feedbackId,
      authorUserId: userFeedbackMessages.authorUserId,
      authorRole: userFeedbackMessages.authorRole,
      content: userFeedbackMessages.content,
      createdAt: userFeedbackMessages.createdAt,
      username: users.username,
      displayName: users.displayName,
    })
    .from(userFeedbackMessages)
    .leftJoin(users, eq(userFeedbackMessages.authorUserId, users.id))
    .where(eq(userFeedbackMessages.feedbackId, feedbackId))
    .orderBy(asc(userFeedbackMessages.createdAt), asc(userFeedbackMessages.id))
    .all();

  const attachmentRows = db
    .select()
    .from(userFeedbackAttachments)
    .where(eq(userFeedbackAttachments.feedbackId, feedbackId))
    .orderBy(asc(userFeedbackAttachments.createdAt), asc(userFeedbackAttachments.id))
    .all();

  const byMessage = new Map<string, FeedbackAttachmentView[]>();
  for (const row of attachmentRows) {
    const list = byMessage.get(row.messageId) ?? [];
    list.push(toAttachmentView(row));
    byMessage.set(row.messageId, list);
  }

  return messageRows.map((row) => ({
    id: row.id,
    feedbackId: row.feedbackId,
    authorUserId: row.authorUserId,
    authorRole: row.authorRole,
    authorName:
      row.displayName || row.username || (row.authorRole === "admin" ? "管理员" : "已删除用户"),
    content: row.content,
    attachments: byMessage.get(row.id) ?? [],
    createdAt: row.createdAt,
  }));
}

function hasUnreadReplyForUser(row: Pick<FeedbackRow, "lastAdminReplyAt" | "userLastReadAt">): boolean {
  return row.lastAdminReplyAt !== null && row.lastAdminReplyAt > row.userLastReadAt;
}

function hasUnreadForAdmin(
  row: Pick<FeedbackRow, "status" | "adminLastReadAt" | "lastUserMessageAt">,
): boolean {
  return (
    row.status !== "closed" &&
    (row.adminLastReadAt === null || row.lastUserMessageAt > row.adminLastReadAt)
  );
}

export function countFeedbackAttachments(db: Db, feedbackId: string): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(userFeedbackAttachments)
    .where(eq(userFeedbackAttachments.feedbackId, feedbackId))
    .get();
  return Number(row?.count ?? 0);
}

export function sumUserFeedbackAttachmentBytes(db: Db, userId: string): number {
  const row = db
    .select({ total: sql<number>`coalesce(sum(${userFeedbackAttachments.sizeBytes}), 0)` })
    .from(userFeedbackAttachments)
    .where(eq(userFeedbackAttachments.uploaderUserId, userId))
    .get();
  return Number(row?.total ?? 0);
}

export function countUserUnreadFeedbackReplies(db: Db, userId: string): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(userFeedback)
    .where(
      and(
        eq(userFeedback.userId, userId),
        sql`${userFeedback.lastAdminReplyAt} is not null and ${userFeedback.lastAdminReplyAt} > ${userFeedback.userLastReadAt}`,
      ),
    )
    .get();
  return Number(row?.count ?? 0);
}

export function countAdminUnreadFeedback(db: Db): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(userFeedback)
    .where(
      and(
        ne(userFeedback.status, "closed"),
        or(
          isNull(userFeedback.adminLastReadAt),
          sql`${userFeedback.lastUserMessageAt} > ${userFeedback.adminLastReadAt}`,
        ),
      ),
    )
    .get();
  return Number(row?.count ?? 0);
}

export function createFeedbackWithMessage(
  db: Db,
  input: {
    userId: string;
    category: FeedbackCategory;
    title: string;
    content: string;
    attachments: FeedbackAttachmentInput[];
    now?: number;
  },
): FeedbackDetailView {
  const now = input.now ?? Date.now();
  const feedbackId = randomUUID();
  const messageId = randomUUID();

  db.transaction((tx) => {
    tx.insert(userFeedback)
      .values({
        id: feedbackId,
        userId: input.userId,
        category: input.category,
        title: input.title,
        status: "open",
        lastMessageAt: now,
        lastAdminReplyAt: null,
        lastUserMessageAt: now,
        userLastReadAt: now,
        adminLastReadAt: null,
        messageCount: 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    tx.insert(userFeedbackMessages)
      .values({
        id: messageId,
        feedbackId,
        authorUserId: input.userId,
        authorRole: "user",
        content: input.content,
        createdAt: now,
      })
      .run();

    if (input.attachments.length > 0) {
      tx.insert(userFeedbackAttachments)
        .values(
          input.attachments.map((att) => ({
            id: att.id,
            feedbackId,
            messageId,
            uploaderUserId: att.uploaderUserId,
            fileName: att.fileName,
            storageExt: att.storageExt,
            mimeType: att.mimeType,
            isImage: att.isImage ? 1 : 0,
            sizeBytes: att.sizeBytes,
            sha256: att.sha256,
            createdAt: now,
          })),
        )
        .run();
    }
  });

  return findOwnedFeedbackDetail(db, feedbackId, input.userId)!;
}

export function listUserFeedback(
  db: Db,
  filters: {
    userId: string;
    status?: FeedbackStatus;
    category?: FeedbackCategory;
    q?: string;
    limit: number;
    offset: number;
  },
): { items: FeedbackSummaryView[]; total: number } {
  const conditions: SQL[] = [eq(userFeedback.userId, filters.userId)];
  if (filters.status) conditions.push(eq(userFeedback.status, filters.status));
  if (filters.category) conditions.push(eq(userFeedback.category, filters.category));
  const needle = filters.q?.trim();
  if (needle) {
    conditions.push(sql`instr(lower(${userFeedback.title}), lower(${needle})) > 0`);
  }
  const where = and(...conditions);

  const totalRow = db
    .select({ count: sql<number>`count(*)` })
    .from(userFeedback)
    .where(where)
    .get();
  const rows = db
    .select()
    .from(userFeedback)
    .where(where)
    .orderBy(desc(userFeedback.lastMessageAt), desc(userFeedback.id))
    .limit(filters.limit)
    .offset(filters.offset)
    .all();

  const attachmentCounts = countAttachmentsByFeedbackIds(
    db,
    rows.map((r) => r.id),
  );

  return {
    items: rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      category: row.category,
      title: row.title,
      status: row.status,
      messageCount: row.messageCount,
      attachmentCount: attachmentCounts.get(row.id) ?? 0,
      hasUnreadReply: hasUnreadReplyForUser(row),
      lastMessageAt: row.lastMessageAt,
      lastAdminReplyAt: row.lastAdminReplyAt,
      lastUserMessageAt: row.lastUserMessageAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    total: Number(totalRow?.count ?? 0),
  };
}

export function findOwnedFeedback(
  db: Db,
  feedbackId: string,
  userId: string,
): FeedbackRow | undefined {
  return db
    .select()
    .from(userFeedback)
    .where(and(eq(userFeedback.id, feedbackId), eq(userFeedback.userId, userId)))
    .get();
}

export function findOwnedFeedbackDetail(
  db: Db,
  feedbackId: string,
  userId: string,
): FeedbackDetailView | undefined {
  const row = findOwnedFeedback(db, feedbackId, userId);
  if (!row) return undefined;
  const messages = loadMessagesWithAttachments(db, row.id);
  const attachmentCount = messages.reduce((sum, m) => sum + m.attachments.length, 0);
  return {
    id: row.id,
    userId: row.userId,
    category: row.category,
    title: row.title,
    status: row.status,
    messageCount: row.messageCount,
    attachmentCount,
    hasUnreadReply: hasUnreadReplyForUser(row),
    lastMessageAt: row.lastMessageAt,
    lastAdminReplyAt: row.lastAdminReplyAt,
    lastUserMessageAt: row.lastUserMessageAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    messages,
  };
}

export function markFeedbackReadByUser(
  db: Db,
  feedbackId: string,
  userId: string,
  now = Date.now(),
): void {
  const row = findOwnedFeedback(db, feedbackId, userId);
  if (!row) return;
  const readAt = Math.max(now, row.lastAdminReplyAt ?? 0, row.userLastReadAt);
  db.update(userFeedback)
    .set({ userLastReadAt: readAt })
    .where(and(eq(userFeedback.id, feedbackId), eq(userFeedback.userId, userId)))
    .run();
}

export function addUserFeedbackReply(
  db: Db,
  input: {
    feedbackId: string;
    userId: string;
    content: string;
    attachments: FeedbackAttachmentInput[];
    maxAttachmentsPerTicket: number;
    now?: number;
  },
): { feedback: FeedbackDetailView; message: FeedbackMessageView } {
  const now = input.now ?? Date.now();
  const messageId = randomUUID();

  db.transaction((tx) => {
    const existing = tx
      .select()
      .from(userFeedback)
      .where(and(eq(userFeedback.id, input.feedbackId), eq(userFeedback.userId, input.userId)))
      .get();
    if (!existing) throw new FeedbackNotFoundError();
    if (existing.status === "closed") throw new FeedbackClosedError();

    if (input.attachments.length > 0) {
      const currentCount = countAttachmentsByFeedbackIds(tx as unknown as Db, [existing.id]).get(existing.id) ?? 0;
      if (currentCount + input.attachments.length > input.maxAttachmentsPerTicket) {
        throw new FeedbackAttachmentLimitError(input.maxAttachmentsPerTicket);
      }
    }

    const messageTime = Math.max(now, existing.lastMessageAt + 1);
    tx.insert(userFeedbackMessages)
      .values({
        id: messageId,
        feedbackId: existing.id,
        authorUserId: input.userId,
        authorRole: "user",
        content: input.content,
        createdAt: messageTime,
      })
      .run();

    if (input.attachments.length > 0) {
      tx.insert(userFeedbackAttachments)
        .values(
          input.attachments.map((att) => ({
            id: att.id,
            feedbackId: existing.id,
            messageId,
            uploaderUserId: att.uploaderUserId,
            fileName: att.fileName,
            storageExt: att.storageExt,
            mimeType: att.mimeType,
            isImage: att.isImage ? 1 : 0,
            sizeBytes: att.sizeBytes,
            sha256: att.sha256,
            createdAt: messageTime,
          })),
        )
        .run();
    }

    const nextStatus: FeedbackStatus =
      existing.status === "resolved" ? "open" : existing.status;

    tx.update(userFeedback)
      .set({
        status: nextStatus,
        lastMessageAt: messageTime,
        lastUserMessageAt: messageTime,
        userLastReadAt: Math.max(messageTime, existing.lastAdminReplyAt ?? 0),
        messageCount: existing.messageCount + 1,
        updatedAt: messageTime,
      })
      .where(and(eq(userFeedback.id, existing.id), eq(userFeedback.userId, input.userId)))
      .run();
  });

  const feedback = findOwnedFeedbackDetail(db, input.feedbackId, input.userId)!;
  const message = feedback.messages.find((m) => m.id === messageId)!;
  return { feedback, message };
}

export function findOwnedFeedbackAttachment(
  db: Db,
  attachmentId: string,
  userId: string,
): FeedbackAttachmentRow | undefined {
  const row = db
    .select({ attachment: userFeedbackAttachments })
    .from(userFeedbackAttachments)
    .innerJoin(userFeedback, eq(userFeedbackAttachments.feedbackId, userFeedback.id))
    .where(and(eq(userFeedbackAttachments.id, attachmentId), eq(userFeedback.userId, userId)))
    .get();
  return row?.attachment;
}

export function listAdminFeedback(
  db: Db,
  filters: {
    status?: FeedbackStatus;
    category?: FeedbackCategory;
    userId?: string;
    q?: string;
    unreadOnly?: boolean;
    limit: number;
    offset: number;
  },
): { items: AdminFeedbackSummaryView[]; total: number; stats: AdminFeedbackStats } {
  const conditions: SQL[] = [];
  if (filters.status) conditions.push(eq(userFeedback.status, filters.status));
  if (filters.category) conditions.push(eq(userFeedback.category, filters.category));
  if (filters.userId) conditions.push(eq(userFeedback.userId, filters.userId));
  if (filters.unreadOnly) {
    conditions.push(ne(userFeedback.status, "closed"));
    conditions.push(
      or(
        isNull(userFeedback.adminLastReadAt),
        sql`${userFeedback.lastUserMessageAt} > ${userFeedback.adminLastReadAt}`,
      )!,
    );
  }
  const needle = filters.q?.trim();
  if (needle) {
    conditions.push(
      or(
        sql`instr(lower(${userFeedback.title}), lower(${needle})) > 0`,
        sql`instr(lower(coalesce(${users.username}, '')), lower(${needle})) > 0`,
        sql`instr(lower(coalesce(${users.displayName}, '')), lower(${needle})) > 0`,
      )!,
    );
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const totalRow = db
    .select({ count: sql<number>`count(*)` })
    .from(userFeedback)
    .leftJoin(users, eq(userFeedback.userId, users.id))
    .where(where)
    .get();

  const rows = db
    .select({
      feedback: userFeedback,
      username: users.username,
      displayName: users.displayName,
    })
    .from(userFeedback)
    .leftJoin(users, eq(userFeedback.userId, users.id))
    .where(where)
    .orderBy(desc(userFeedback.lastMessageAt), desc(userFeedback.id))
    .limit(filters.limit)
    .offset(filters.offset)
    .all();

  const attachmentCounts = countAttachmentsByFeedbackIds(
    db,
    rows.map((r) => r.feedback.id),
  );

  const statusRows = db
    .select({
      status: userFeedback.status,
      count: sql<number>`count(*)`,
    })
    .from(userFeedback)
    .groupBy(userFeedback.status)
    .all();

  const stats: AdminFeedbackStats = {
    open: 0,
    inProgress: 0,
    resolved: 0,
    closed: 0,
    unread: countAdminUnreadFeedback(db),
  };
  for (const r of statusRows) {
    if (r.status === "open") stats.open = Number(r.count);
    else if (r.status === "in_progress") stats.inProgress = Number(r.count);
    else if (r.status === "resolved") stats.resolved = Number(r.count);
    else if (r.status === "closed") stats.closed = Number(r.count);
  }

  return {
    items: rows.map(({ feedback, username, displayName }) => ({
      id: feedback.id,
      userId: feedback.userId,
      username: username ?? "unknown",
      displayName: displayName ?? null,
      category: feedback.category,
      title: feedback.title,
      status: feedback.status,
      messageCount: feedback.messageCount,
      attachmentCount: attachmentCounts.get(feedback.id) ?? 0,
      hasUnreadReply: hasUnreadReplyForUser(feedback),
      hasUnreadForAdmin: hasUnreadForAdmin(feedback),
      lastMessageAt: feedback.lastMessageAt,
      lastAdminReplyAt: feedback.lastAdminReplyAt,
      lastUserMessageAt: feedback.lastUserMessageAt,
      createdAt: feedback.createdAt,
      updatedAt: feedback.updatedAt,
    })),
    total: Number(totalRow?.count ?? 0),
    stats,
  };
}

export function findAdminFeedbackDetail(
  db: Db,
  feedbackId: string,
): AdminFeedbackDetailView | undefined {
  const row = db
    .select({
      feedback: userFeedback,
      username: users.username,
      displayName: users.displayName,
    })
    .from(userFeedback)
    .leftJoin(users, eq(userFeedback.userId, users.id))
    .where(eq(userFeedback.id, feedbackId))
    .get();
  if (!row) return undefined;
  const { feedback, username, displayName } = row;
  const messages = loadMessagesWithAttachments(db, feedback.id);
  const attachmentCount = messages.reduce((sum, m) => sum + m.attachments.length, 0);
  return {
    id: feedback.id,
    userId: feedback.userId,
    username: username ?? "unknown",
    displayName: displayName ?? null,
    category: feedback.category,
    title: feedback.title,
    status: feedback.status,
    messageCount: feedback.messageCount,
    attachmentCount,
    hasUnreadReply: hasUnreadReplyForUser(feedback),
    hasUnreadForAdmin: hasUnreadForAdmin(feedback),
    lastMessageAt: feedback.lastMessageAt,
    lastAdminReplyAt: feedback.lastAdminReplyAt,
    lastUserMessageAt: feedback.lastUserMessageAt,
    createdAt: feedback.createdAt,
    updatedAt: feedback.updatedAt,
    messages,
  };
}

export function markFeedbackReadByAdmin(db: Db, feedbackId: string, now = Date.now()): void {
  const row = db.select().from(userFeedback).where(eq(userFeedback.id, feedbackId)).get();
  if (!row) return;
  const readAt = Math.max(now, row.lastUserMessageAt, row.adminLastReadAt ?? 0);
  db.update(userFeedback)
    .set({ adminLastReadAt: readAt })
    .where(eq(userFeedback.id, feedbackId))
    .run();
}

export function addAdminFeedbackReply(
  db: Db,
  input: {
    feedbackId: string;
    adminUserId: string;
    content: string;
    nextStatus?: FeedbackStatus;
    attachments: FeedbackAttachmentInput[];
    maxAttachmentsPerTicket: number;
    now?: number;
  },
): { feedback: AdminFeedbackDetailView; message: FeedbackMessageView } {
  const now = input.now ?? Date.now();
  const messageId = randomUUID();

  db.transaction((tx) => {
    const existing = tx
      .select()
      .from(userFeedback)
      .where(eq(userFeedback.id, input.feedbackId))
      .get();
    if (!existing) throw new FeedbackNotFoundError();

    if (input.attachments.length > 0) {
      const currentCount =
        countAttachmentsByFeedbackIds(tx as unknown as Db, [existing.id]).get(existing.id) ?? 0;
      if (currentCount + input.attachments.length > input.maxAttachmentsPerTicket) {
        throw new FeedbackAttachmentLimitError(input.maxAttachmentsPerTicket);
      }
    }

    const messageTime = Math.max(now, existing.lastMessageAt + 1, existing.userLastReadAt + 1);
    tx.insert(userFeedbackMessages)
      .values({
        id: messageId,
        feedbackId: existing.id,
        authorUserId: input.adminUserId,
        authorRole: "admin",
        content: input.content,
        createdAt: messageTime,
      })
      .run();

    if (input.attachments.length > 0) {
      tx.insert(userFeedbackAttachments)
        .values(
          input.attachments.map((att) => ({
            id: att.id,
            feedbackId: existing.id,
            messageId,
            uploaderUserId: att.uploaderUserId,
            fileName: att.fileName,
            storageExt: att.storageExt,
            mimeType: att.mimeType,
            isImage: att.isImage ? 1 : 0,
            sizeBytes: att.sizeBytes,
            sha256: att.sha256,
            createdAt: messageTime,
          })),
        )
        .run();
    }

    const nextStatus: FeedbackStatus =
      input.nextStatus ?? (existing.status === "open" ? "in_progress" : existing.status);

    tx.update(userFeedback)
      .set({
        status: nextStatus,
        lastMessageAt: messageTime,
        lastAdminReplyAt: messageTime,
        adminLastReadAt: Math.max(messageTime, existing.lastUserMessageAt),
        messageCount: existing.messageCount + 1,
        updatedAt: messageTime,
      })
      .where(eq(userFeedback.id, existing.id))
      .run();
  });

  const feedback = findAdminFeedbackDetail(db, input.feedbackId)!;
  const message = feedback.messages.find((m) => m.id === messageId)!;
  return { feedback, message };
}

export function updateAdminFeedbackStatus(
  db: Db,
  feedbackId: string,
  status: FeedbackStatus,
  now = Date.now(),
): AdminFeedbackDetailView | undefined {
  const existing = db.select().from(userFeedback).where(eq(userFeedback.id, feedbackId)).get();
  if (!existing) return undefined;
  db.update(userFeedback)
    .set({
      status,
      adminLastReadAt: Math.max(now, existing.lastUserMessageAt, existing.adminLastReadAt ?? 0),
      updatedAt: now,
    })
    .where(eq(userFeedback.id, feedbackId))
    .run();
  return findAdminFeedbackDetail(db, feedbackId);
}

export function deleteAdminFeedback(db: Db, feedbackId: string): string[] | null {
  const existing = db.select().from(userFeedback).where(eq(userFeedback.id, feedbackId)).get();
  if (!existing) return null;
  const attachmentIds = db
    .select({ id: userFeedbackAttachments.id })
    .from(userFeedbackAttachments)
    .where(eq(userFeedbackAttachments.feedbackId, feedbackId))
    .all()
    .map((r) => r.id);
  db.delete(userFeedback).where(eq(userFeedback.id, feedbackId)).run();
  return attachmentIds;
}

export function findAdminFeedbackAttachment(
  db: Db,
  attachmentId: string,
): FeedbackAttachmentRow | undefined {
  return db
    .select()
    .from(userFeedbackAttachments)
    .where(eq(userFeedbackAttachments.id, attachmentId))
    .get();
}
