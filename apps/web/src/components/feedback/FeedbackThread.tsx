import { useState } from "react";
import { Download, FileText, ShieldCheck } from "lucide-react";
import {
  feedbackAttachmentUrl,
  type FeedbackAttachmentItem,
  type FeedbackMessageItem,
} from "../../lib/api";
import { formatBytes } from "../../lib/attachment-format";
import { cn, formatDateTime } from "../../lib/utils";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";

export function FeedbackThread({
  messages,
  isAdmin = false,
}: {
  messages: FeedbackMessageItem[];
  isAdmin?: boolean;
}) {
  const [previewImage, setPreviewImage] = useState<FeedbackAttachmentItem | null>(null);

  return (
    <div className="space-y-4">
      {messages.map((message) => {
        const fromAdmin = message.authorRole === "admin";
        return (
          <article
            key={message.id}
            className={cn(
              "rounded-xl border p-4",
              fromAdmin
                ? "border-brand/25 bg-brandsoft/30"
                : "border-line bg-surface",
            )}
          >
            <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-ink">{message.authorName}</span>
                {fromAdmin ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-brand/15 px-2 py-0.5 text-[10px] font-semibold text-brandtext">
                    <ShieldCheck className="h-3 w-3" />
                    管理员回复
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-full bg-subtle px-2 py-0.5 text-[10px] text-muted">
                    用户
                  </span>
                )}
              </div>
              <time className="text-[11px] text-muted">{formatDateTime(message.createdAt)}</time>
            </header>

            <div className="whitespace-pre-wrap break-words text-[13.5px] leading-6 text-ink">
              {message.content}
            </div>

            {message.attachments.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {message.attachments.map((att) => {
                  const viewUrl = feedbackAttachmentUrl(att.id, { admin: isAdmin });
                  const downloadUrl = feedbackAttachmentUrl(att.id, {
                    admin: isAdmin,
                    download: true,
                  });
                  if (att.isImage) {
                    return (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => setPreviewImage(att)}
                        className="group overflow-hidden rounded-lg border border-line bg-surface text-left transition-colors hover:border-brand/40"
                      >
                        <img
                          src={viewUrl}
                          alt={att.fileName}
                          loading="lazy"
                          className="h-28 w-40 object-cover"
                        />
                        <div className="flex items-center justify-between gap-2 px-2 py-1 text-[11px] text-muted">
                          <span className="truncate">{att.fileName}</span>
                          <span className="shrink-0">{formatBytes(att.sizeBytes)}</span>
                        </div>
                      </button>
                    );
                  }
                  return (
                    <a
                      key={att.id}
                      href={downloadUrl}
                      download={att.fileName}
                      className="flex max-w-[260px] items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-[12px] text-ink transition-colors hover:border-brand/40 hover:bg-subtle/60"
                    >
                      <FileText className="h-4 w-4 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{att.fileName}</span>
                        <span className="block text-[11px] text-muted">
                          {formatBytes(att.sizeBytes)}
                        </span>
                      </span>
                      <Download className="h-3.5 w-3.5 shrink-0 text-muted" />
                    </a>
                  );
                })}
              </div>
            ) : null}
          </article>
        );
      })}

      <Dialog open={previewImage !== null} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="truncate">{previewImage?.fileName}</DialogTitle>
            <DialogDescription>
              {previewImage ? formatBytes(previewImage.sizeBytes) : ""}
            </DialogDescription>
          </DialogHeader>
          {previewImage ? (
            <>
              <DialogBody className="flex items-center justify-center">
                <div className="flex max-h-[65vh] w-full items-center justify-center overflow-auto rounded-lg border border-line bg-subtle/40 p-2">
                  <img
                    src={feedbackAttachmentUrl(previewImage.id, { admin: isAdmin })}
                    alt={previewImage.fileName}
                    className="max-h-[62vh] w-auto rounded object-contain"
                  />
                </div>
              </DialogBody>
              <DialogFooter>
                <a
                  href={feedbackAttachmentUrl(previewImage.id, {
                    admin: isAdmin,
                    download: true,
                  })}
                  download={previewImage.fileName}
                  className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-surface px-3 text-xs font-medium text-inksoft transition-colors hover:border-linestrong hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  <Download className="h-3.5 w-3.5" />
                  下载原图
                </a>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
