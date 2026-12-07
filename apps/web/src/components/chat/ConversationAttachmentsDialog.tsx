import { useRef } from "react";
import { Eye, Plus, Trash2 } from "lucide-react";
import type { ConversationAttachmentSummary } from "../../lib/api";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { attachmentTypeLabel, formatAttachmentStats } from "../../lib/attachment-format";
import { AttachmentTypeIcon } from "./attachment-ui";

export interface ConversationAttachmentsDialogProps {
  open: boolean;
  attachments: ConversationAttachmentSummary[];
  busy: boolean;
  uploading?: boolean;
  deletingId?: string | null;
  error?: string | null;
  onClose: () => void;
  onPreview: (attachmentId: string) => void;
  onAddFiles?: (files: File[]) => void;
  onDelete?: (attachmentId: string) => void;
}

export function ConversationAttachmentsDialog({
  open,
  attachments,
  busy,
  uploading = false,
  deletingId = null,
  error = null,
  onClose,
  onPreview,
  onAddFiles,
  onDelete,
}: ConversationAttachmentsDialogProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>会话附件（{attachments.length}）</DialogTitle>
          <DialogDescription>
            已上传到当前会话的 Word、PDF、文本或图片附件，可在后续提问中持续引用分析。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[55vh] space-y-2.5 overflow-y-auto px-4 py-3">
          {error ? (
            <p role="alert" className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger">
              {error}
            </p>
          ) : null}

          {attachments.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted">当前会话还没有文档或图片附件。</p>
          ) : (
            <ul className="space-y-2">
              {attachments.map((att) => (
                <li
                  key={att.id}
                  className="flex items-center gap-2.5 rounded-lg border border-line bg-subtle/40 px-3 py-2 text-xs"
                >
                  <AttachmentTypeIcon fileType={att.fileType} className="h-4 w-4 shrink-0 text-brand" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-ink">{att.fileName}</span>
                      <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[10px] text-muted">
                        {attachmentTypeLabel(att.fileType)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted">
                      {formatAttachmentStats({
                        fileType: att.fileType,
                        sizeBytes: att.sizeBytes,
                        pageCount: att.pageCount,
                        imageCount: att.imageCount,
                        scannedPagesCount: att.scannedPages.length,
                      })}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => onPreview(att.id)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      预览
                    </Button>
                    {onDelete ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`删除附件 ${att.fileName}`}
                        disabled={busy || deletingId === att.id}
                        className="h-7 w-7 text-muted hover:text-danger"
                        onClick={() => onDelete(att.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <DialogFooter>
          {onAddFiles ? (
            <>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept=".docx,.pdf,.txt,.md,.png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  if (files.length > 0) onAddFiles(files);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || uploading}
                onClick={() => inputRef.current?.click()}
              >
                <Plus className="h-3.5 w-3.5" />
                {uploading ? "上传中…" : "继续上传附件"}
              </Button>
            </>
          ) : null}
          <Button type="button" size="sm" onClick={onClose}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
