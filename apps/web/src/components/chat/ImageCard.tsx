import { useState } from "react";
import { Download, Image as ImageIcon, Maximize2, X } from "lucide-react";
import { artifactImageUrl } from "../../lib/api";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export function imageTitleFromSpec(spec: unknown, fallback = "统计图表"): string {
  if (spec && typeof spec === "object" && !Array.isArray(spec)) {
    const raw = (spec as { title?: unknown }).title;
    if (typeof raw === "string" && raw.trim()) {
      return raw.trim();
    }
  }
  return fallback;
}

export interface ImageCardProps {
  artifactId: string;
  title?: string;
  src?: string;
  flat?: boolean;
  compact?: boolean;
  className?: string;
}

export function ImageCard({
  artifactId,
  title,
  src,
  flat = false,
  compact = false,
  className,
}: ImageCardProps) {
  const [failed, setFailed] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  const label = title?.trim() || "统计图表";
  const imageSrc = src ?? artifactImageUrl(artifactId);
  const safeFile = label.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "chart";

  return (
    <>
      <div
        className={cn(
          "report-artifact overflow-hidden bg-surface",
          !flat && "rounded-xl border border-line shadow-card",
          className,
        )}
      >
        <div className="flex items-center gap-2 border-b border-line bg-subtle px-3 py-1.5">
          <ImageIcon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
          <span className="min-w-0 truncate text-xs font-medium text-inksoft">{label}</span>
          <div className="ml-auto flex items-center gap-1">
            {!failed ? (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted hover:text-ink"
                      aria-label={`放大查看 ${label}`}
                      onClick={() => setZoomOpen(true)}
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>放大查看</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <a
                      href={imageSrc}
                      download={`${safeFile}.png`}
                      aria-label={`下载 ${label}`}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-line/50 hover:text-ink"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  </TooltipTrigger>
                  <TooltipContent>下载 PNG</TooltipContent>
                </Tooltip>
              </>
            ) : null}
          </div>
        </div>
        {failed ? (
          <div className="px-3 py-6 text-center text-xs text-muted">图片加载失败或已丢失</div>
        ) : (
          <div className="flex justify-center bg-white p-2">
            <img
              src={imageSrc}
              alt={label}
              loading="lazy"
              onError={() => setFailed(true)}
              className={cn(
                "max-w-full cursor-zoom-in rounded object-contain",
                compact ? "max-h-56" : "max-h-[460px]",
              )}
              onClick={() => setZoomOpen(true)}
            />
          </div>
        )}
      </div>

      <Dialog open={zoomOpen} onOpenChange={setZoomOpen}>
        <DialogContent className="max-w-4xl p-4" hideClose>
          <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <DialogTitle className="text-sm">{label}</DialogTitle>
              <DialogDescription className="sr-only">统计图表大图预览</DialogDescription>
            </div>
            <div className="flex items-center gap-1">
              <a
                href={imageSrc}
                download={`${safeFile}.png`}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs text-inksoft hover:bg-subtle"
              >
                <Download className="h-3.5 w-3.5" />
                下载 PNG
              </a>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭预览"
                onClick={() => setZoomOpen(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="flex max-h-[75vh] justify-center overflow-auto rounded bg-white p-2">
            <img src={imageSrc} alt={label} className="max-w-full object-contain" />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
