export const FEEDBACK_CATEGORIES = ["bug", "feature", "question", "other"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  bug: "问题反馈",
  feature: "功能建议",
  question: "使用咨询",
  other: "其他",
};

export const FEEDBACK_STATUSES = ["open", "in_progress", "resolved", "closed"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  open: "待处理",
  in_progress: "处理中",
  resolved: "已解决",
  closed: "已关闭",
};

export const FEEDBACK_TITLE_MAX_LENGTH = 120;
export const FEEDBACK_CONTENT_MAX_LENGTH = 5000;
export const FEEDBACK_MAX_FILES_PER_MESSAGE = 5;
export const FEEDBACK_MAX_FILES_PER_TICKET = 20;
export const FEEDBACK_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
export const FEEDBACK_MAX_TOTAL_UPLOAD_BYTES = 25 * 1024 * 1024;
export const FEEDBACK_USER_QUOTA_BYTES = 200 * 1024 * 1024;

export const FEEDBACK_IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
] as const;

export const FEEDBACK_ALLOWED_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".pdf",
  ".txt",
  ".log",
  ".md",
  ".csv",
  ".json",
  ".docx",
  ".xlsx",
] as const;

export type FeedbackAllowedExtension = (typeof FEEDBACK_ALLOWED_EXTENSIONS)[number];
