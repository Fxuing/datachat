export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function attachmentTypeLabel(fileType: string): string {
  switch (fileType) {
    case "docx":
      return "Word";
    case "pdf":
      return "PDF";
    case "md":
      return "Markdown";
    case "txt":
      return "文本";
    case "image":
      return "图片";
    default:
      return fileType.toUpperCase();
  }
}

export function formatAttachmentStats(input: {
  fileType: string;
  sizeBytes: number;
  pageCount?: number;
  imageCount?: number;
  scannedPagesCount?: number;
}): string {
  const parts: string[] = [formatBytes(input.sizeBytes)];
  if (input.pageCount && input.pageCount > 0) parts.push(`${input.pageCount} 页`);
  if (input.imageCount && input.imageCount > 0 && input.fileType !== "image") {
    parts.push(`${input.imageCount} 图`);
  }
  if (input.scannedPagesCount && input.scannedPagesCount > 0) {
    parts.push(`${input.scannedPagesCount} 扫描页`);
  }
  return parts.join(" · ");
}
