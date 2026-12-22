import { useEffect, useMemo, useRef, type ClipboardEvent } from "react";
import {
  FEEDBACK_ALLOWED_EXTENSIONS,
  FEEDBACK_IMAGE_EXTENSIONS,
  FEEDBACK_MAX_FILES_PER_MESSAGE,
  FEEDBACK_MAX_FILE_SIZE_BYTES,
  FEEDBACK_MAX_TOTAL_UPLOAD_BYTES,
} from "@datachat/shared";
import { FileText, Paperclip, X } from "lucide-react";
import { formatBytes } from "../../lib/attachment-format";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

const ALLOWED_EXT_SET = new Set<string>(FEEDBACK_ALLOWED_EXTENSIONS);
const IMAGE_EXT_SET = new Set<string>(FEEDBACK_IMAGE_EXTENSIONS);
const ACCEPT_ATTR = FEEDBACK_ALLOWED_EXTENSIONS.join(",");

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

export function validatePickedFeedbackFiles(
  existing: File[],
  incoming: File[],
): { accepted: File[]; error: string | null } {
  const next = [...existing];
  let totalBytes = next.reduce((sum, f) => sum + f.size, 0);
  const errors: string[] = [];

  for (const file of incoming) {
    if (next.length >= FEEDBACK_MAX_FILES_PER_MESSAGE) {
      errors.push(`单次最多上传 ${FEEDBACK_MAX_FILES_PER_MESSAGE} 个附件`);
      break;
    }
    const ext = getFileExtension(file.name);
    if (!ALLOWED_EXT_SET.has(ext)) {
      errors.push(`不支持「${file.name}」的格式`);
      continue;
    }
    if (file.size === 0) {
      errors.push(`「${file.name}」为空文件`);
      continue;
    }
    if (file.size > FEEDBACK_MAX_FILE_SIZE_BYTES) {
      errors.push(`「${file.name}」超过 10 MB 上限`);
      continue;
    }
    if (totalBytes + file.size > FEEDBACK_MAX_TOTAL_UPLOAD_BYTES) {
      errors.push("单次上传总大小不能超过 25 MB");
      break;
    }
    next.push(file);
    totalBytes += file.size;
  }

  return {
    accepted: next,
    error: errors.length > 0 ? errors[0]! : null,
  };
}

export function extractPastedFeedbackFiles(event: ClipboardEvent<HTMLElement>): File[] {
  const items = event.clipboardData?.items;
  if (!items) return [];
  const files: File[] = [];
  for (const item of Array.from(items)) {
    if (item.kind !== "file") continue;
    const raw = item.getAsFile();
    if (!raw) continue;
    if (raw.name && getFileExtension(raw.name)) {
      files.push(raw);
      continue;
    }
    const ext =
      raw.type === "image/jpeg"
        ? ".jpg"
        : raw.type === "image/webp"
          ? ".webp"
          : raw.type === "image/gif"
            ? ".gif"
            : raw.type === "image/png"
              ? ".png"
              : "";
    if (!ext) continue;
    const fileName = `screenshot-${Date.now()}-${files.length + 1}${ext}`;
    files.push(new File([raw], fileName, { type: raw.type }));
  }
  return files;
}

export function FeedbackFilePicker({
  files,
  onChange,
  onError,
  disabled = false,
  compact = false,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  onError: (message: string | null) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const previews = useMemo(
    () =>
      files.map((file) => {
        const isImage = IMAGE_EXT_SET.has(getFileExtension(file.name));
        return {
          file,
          isImage,
          url: isImage ? URL.createObjectURL(file) : null,
        };
      }),
    [files],
  );

  useEffect(() => {
    return () => {
      for (const item of previews) {
        if (item.url) URL.revokeObjectURL(item.url);
      }
    };
  }, [previews]);

  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const result = validatePickedFeedbackFiles(files, incoming);
    onChange(result.accepted);
    onError(result.error);
  };

  const removeAt = (index: number) => {
    onChange(files.filter((_, i) => i !== index));
    onError(null);
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_ATTR}
        multiple
        disabled={disabled}
        className="hidden"
        data-testid="feedback-file-input"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          addFiles(picked);
          e.target.value = "";
        }}
      />

      {previews.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {previews.map((item, idx) => (
            <div
              key={`${item.file.name}-${item.file.size}-${idx}`}
              className="group relative flex items-center gap-2 rounded-lg border border-line bg-subtle/50 p-1.5 pr-7 text-[12px]"
            >
              {item.isImage && item.url ? (
                <img
                  src={item.url}
                  alt={item.file.name}
                  className="h-10 w-10 rounded object-cover"
                />
              ) : (
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-surface text-muted">
                  <FileText className="h-4 w-4" />
                </span>
              )}
              <div className="min-w-0 max-w-[160px]">
                <p className="truncate font-medium text-ink">{item.file.name}</p>
                <p className="text-[11px] text-muted">{formatBytes(item.file.size)}</p>
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={`移除附件 ${item.file.name}`}
                    disabled={disabled}
                    onClick={() => removeAt(idx)}
                    className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-ink disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">移除附件</TooltipContent>
              </Tooltip>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || files.length >= FEEDBACK_MAX_FILES_PER_MESSAGE}
          onClick={() => inputRef.current?.click()}
          className="h-8 gap-1.5 text-xs"
        >
          <Paperclip className="h-3.5 w-3.5" />
          添加截图或文件
        </Button>
        {!compact ? (
          <span className="text-[11px] text-muted">
            支持粘贴截图；最多 {FEEDBACK_MAX_FILES_PER_MESSAGE} 个，单个 ≤ 10 MB，支持图片 / PDF /
            文本 / Office 文档
          </span>
        ) : (
          <span className="text-[11px] text-muted">
            {files.length}/{FEEDBACK_MAX_FILES_PER_MESSAGE} · 单文件 ≤ 10 MB
          </span>
        )}
      </div>
    </div>
  );
}
