import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Download, Eye, Table2 } from "lucide-react";
import {
  attachmentDownloadUrl,
  attachmentImageUrl,
  getAttachmentDetail,
} from "../../lib/api";
import { queryKeys } from "../../lib/query";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { PageSpinner } from "../ui/spinner";
import { attachmentTypeLabel, formatBytes } from "../../lib/attachment-format";
import { AttachmentTypeIcon } from "./attachment-ui";

export interface AttachmentPreviewDialogProps {
  attachmentId: string | null;
  onClose: () => void;
}

export function AttachmentPreviewDialog({
  attachmentId,
  onClose,
}: AttachmentPreviewDialogProps) {
  const detailQuery = useQuery({
    queryKey: queryKeys.attachmentDetail(attachmentId ?? ""),
    queryFn: () => getAttachmentDetail(attachmentId as string),
    enabled: Boolean(attachmentId),
  });

  const att = detailQuery.data?.attachment;
  const previewText = detailQuery.data?.previewText ?? "";
  const hasMorePreview = detailQuery.data?.hasMorePreview ?? false;

  return (
    <Dialog open={Boolean(attachmentId)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6">
            {att ? <AttachmentTypeIcon fileType={att.fileType} className="h-4 w-4 text-brand" /> : null}
            <span className="truncate">{att?.fileName ?? "附件预览"}</span>
          </DialogTitle>
          <DialogDescription>
            {att
              ? `${attachmentTypeLabel(att.fileType)} · ${formatBytes(att.sizeBytes)}${
                  att.pageCount > 0 ? ` · ${att.pageCount} 页` : ""
                }${att.charCount > 0 ? ` · ${att.charCount.toLocaleString("zh-CN")} 字` : ""}${
                  att.tableCount > 0 ? ` · ${att.tableCount} 张表格` : ""
                }${att.imageCount > 0 ? ` · ${att.imageCount} 处视觉内容` : ""}`
              : "正在加载附件详情…"}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto px-4 py-3 text-xs">
          {detailQuery.isPending ? (
            <PageSpinner label="加载附件预览…" />
          ) : detailQuery.isError ? (
            <p role="alert" className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-danger">
              加载附件详情失败，请稍后重试。
            </p>
          ) : att ? (
            <>
              {att.warnings.length > 0 ? (
                <div className="rounded-lg border border-warning/30 bg-warningsoft/60 px-3 py-2 text-ink">
                  <p className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="h-3.5 w-3.5 text-warning" />
                    解析提示
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-inksoft">
                    {att.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {att.scannedPages.length > 0 ? (
                <div className="flex items-center gap-1.5 rounded-lg border border-line bg-subtle px-3 py-2 text-[11px] text-inksoft">
                  <Eye className="h-3.5 w-3.5 shrink-0 text-brand" />
                  <span>
                    第 {att.scannedPages.join("、")} 页为扫描件或低文本页，需配合支持视觉的模型识图分析。
                  </span>
                </div>
              ) : null}

              {att.outline.length > 0 ? (
                <div>
                  <p className="mb-1.5 font-medium text-inksoft">文档大纲</p>
                  <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-line bg-subtle/50 p-2.5">
                    {att.outline.map((item, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 text-[11px] text-inksoft"
                        style={{ paddingLeft: `${Math.max(0, item.level - 1) * 12}px` }}
                      >
                        <span className="truncate">{item.title}</span>
                        {item.pageNumber ? (
                          <span className="shrink-0 font-mono text-[10px] text-muted">
                            p.{item.pageNumber}
                          </span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {att.tables.length > 0 ? (
                <div>
                  <p className="mb-1.5 flex items-center gap-1.5 font-medium text-inksoft">
                    <Table2 className="h-3.5 w-3.5 text-brand" />
                    提取的表格（{att.tables.length}）
                  </p>
                  <div className="space-y-1.5">
                    {att.tables.map((t) => (
                      <div
                        key={t.tableId}
                        className="rounded-lg border border-line bg-subtle/40 px-3 py-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2 font-medium text-ink">
                          <span className="truncate">{t.title}</span>
                          <span className="shrink-0 text-muted">{t.rowCount} 行</span>
                        </div>
                        <p className="mt-1 truncate text-muted">
                          字段：{t.columns.map((c) => c.name).join("、")}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {att.images.length > 0 ? (
                <div>
                  <p className="mb-1.5 font-medium text-inksoft">
                    图片与视觉页（{att.images.length}）
                  </p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {att.images.slice(0, 6).map((img) => (
                      <div
                        key={img.imageId}
                        className="overflow-hidden rounded-lg border border-line bg-subtle/40"
                      >
                        <img
                          src={attachmentImageUrl(att.id, img.imageId)}
                          alt={img.label}
                          loading="lazy"
                          className="h-28 w-full object-contain bg-canvas"
                        />
                        <p className="truncate border-t border-line px-2 py-1 text-[10px] text-muted">
                          {img.label}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {previewText ? (
                <div>
                  <p className="mb-1.5 font-medium text-inksoft">
                    文本预览{hasMorePreview ? "（节选）" : ""}
                  </p>
                  <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-canvas p-3 font-sans text-[12px] leading-relaxed text-ink">
                    {previewText}
                  </pre>
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <DialogFooter>
          {att ? (
            <a
              href={attachmentDownloadUrl(att.id)}
              download={att.fileName}
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-surface px-3 text-xs font-medium text-inksoft transition-colors hover:border-linestrong hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <Download className="h-3.5 w-3.5" />
              下载原文件
            </a>
          ) : null}
          <Button variant="outline" size="sm" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
