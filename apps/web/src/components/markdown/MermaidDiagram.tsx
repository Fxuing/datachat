import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Code2, Loader2, Maximize2, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { cacheKeyFor, readCachedSvg } from "./mermaid-cache";
import { renderMermaidSvg } from "./mermaid-render";

/**
 * Wait for the source to stop changing before rendering. Chat answers stream in
 * token by token, and a half-written fence throws on every delta.
 */
const RENDER_DELAY_MS = 400;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const ZOOM_STEP = 0.25;
const WHEEL_ZOOM_STEP = 0.15;
const VIEWPORT_PADDING_PX = 48;

let sequence = 0;

function clampScale(next: number): number {
  return Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, next)) * 100) / 100;
}

function parseSvgLength(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const match = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(trimmed);
  if (!match?.[1]) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Extract the intrinsic dimensions of the root `<svg>` element from `viewBox` or numeric `width`/`height`. */
export function parseSvgNaturalSize(svg: string): { width: number; height: number } | null {
  const svgTagMatch = /<svg\b([^>]*)>/i.exec(svg);
  if (!svgTagMatch) return null;
  const attrs = svgTagMatch[1] ?? "";

  const viewBoxMatch = /(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const viewBoxRaw = viewBoxMatch?.[1] ?? viewBoxMatch?.[2];
  if (viewBoxRaw) {
    const parts = viewBoxRaw
      .trim()
      .split(/[\s,]+/)
      .map((part) => Number.parseFloat(part));
    const width = parts[2];
    const height = parts[3];
    if (
      parts.length >= 4 &&
      width !== undefined &&
      height !== undefined &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
    ) {
      return { width, height };
    }
  }

  const widthMatch = /(?:^|\s)width\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const heightMatch = /(?:^|\s)height\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const width = parseSvgLength(widthMatch?.[1] ?? widthMatch?.[2]);
  const height = parseSvgLength(heightMatch?.[1] ?? heightMatch?.[2]);
  if (width && height) {
    return { width, height };
  }

  return null;
}

function useIsDark(): boolean {
  const [dark, setDark] = useState(
    () => typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  );

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setDark(root.classList.contains("dark")));
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return dark;
}

/** Renders a ```mermaid fence as an inline figure, with fullscreen zoom/pan and source toggle. */
export const MermaidDiagram = memo(function MermaidDiagram({
  source,
  immediate = false,
  onRenderState,
}: {
  source: string;
  immediate?: boolean;
  onRenderState?: (state: { status: "ready" | "error"; error?: string }) => void;
}) {
  const onRenderStateRef = useRef(onRenderState);
  onRenderStateRef.current = onRenderState;
  const [svg, setSvg] = useState<string | null>(() => {
    if (typeof document === "undefined") return null;
    const dark = document.documentElement.classList.contains("dark");
    return readCachedSvg(cacheKeyFor(dark, source));
  });
  const [failed, setFailed] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [scale, setScale] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const dark = useIsDark();
  const idRef = useRef("");

  if (idRef.current === "") {
    sequence += 1;
    idRef.current = `mermaid-svg-${sequence}`;
  }

  useEffect(() => {
    const key = cacheKeyFor(dark, source);
    const cached = readCachedSvg(key);
    if (cached) {
      setSvg(cached);
      setFailed(false);
      onRenderStateRef.current?.({ status: "ready" });
      return;
    }

    let cancelled = false;
    const render = async () => {
      try {
        const rendered = await renderMermaidSvg(source, { dark, id: idRef.current });
        if (cancelled) return;
        setSvg(rendered);
        setFailed(false);
        onRenderStateRef.current?.({ status: "ready" });
      } catch (error) {
        if (cancelled) return;
        console.warn("mermaid diagram could not be rendered", error);
        setFailed(true);
        onRenderStateRef.current?.({
          status: "error",
          error: error instanceof Error ? error.message : "Mermaid 图表语法错误",
        });
      }
    };

    if (immediate) {
      void render();
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setTimeout(() => {
      void render();
    }, RENDER_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source, dark, immediate]);

  const naturalSize = useMemo(() => (svg ? parseSvgNaturalSize(svg) : null), [svg]);

  const openFullscreen = useCallback(() => {
    setScale(1);
    setDragging(false);
    dragStateRef.current = null;
    setFullscreen(true);
  }, []);

  const closeFullscreen = useCallback(() => {
    setFullscreen(false);
    setScale(1);
    setDragging(false);
    dragStateRef.current = null;
  }, []);

  const zoomIn = useCallback(() => {
    setScale((current) => clampScale(current + ZOOM_STEP));
  }, []);

  const zoomOut = useCallback(() => {
    setScale((current) => clampScale(current - ZOOM_STEP));
  }, []);

  const resetZoom = useCallback(() => {
    setScale(1);
  }, []);

  const fitToViewport = useCallback(() => {
    if (!viewportEl || !naturalSize) {
      setScale(1);
      return;
    }
    const availableWidth = viewportEl.clientWidth - VIEWPORT_PADDING_PX;
    const availableHeight = viewportEl.clientHeight - VIEWPORT_PADDING_PX;
    if (availableWidth <= 0 || availableHeight <= 0) {
      setScale(1);
      return;
    }
    const fitted = Math.min(availableWidth / naturalSize.width, availableHeight / naturalSize.height);
    setScale(clampScale(fitted));
  }, [viewportEl, naturalSize]);

  useEffect(() => {
    if (!fullscreen || !viewportEl) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const delta = event.deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
      setScale((current) => clampScale(current + delta));
    };
    viewportEl.addEventListener("wheel", onWheel, { passive: false });
    return () => viewportEl.removeEventListener("wheel", onWheel);
  }, [fullscreen, viewportEl]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomIn();
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        zoomOut();
      } else if (event.key === "0") {
        event.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen, zoomIn, zoomOut, resetZoom]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !viewportEl) return;
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: viewportEl.scrollLeft,
      scrollTop: viewportEl.scrollTop,
    };
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer events without active capture support.
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || !viewportEl) return;
    viewportEl.scrollLeft = drag.scrollLeft - (event.clientX - drag.startX);
    viewportEl.scrollTop = drag.scrollTop - (event.clientY - drag.startY);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    dragStateRef.current = null;
    setDragging(false);
    try {
      if (event.currentTarget.hasPointerCapture?.(drag.pointerId)) {
        event.currentTarget.releasePointerCapture(drag.pointerId);
      }
    } catch {
      // Ignore synthetic pointer events without active capture support.
    }
  };

  const handleInlineClick = () => {
    if (typeof window !== "undefined" && window.getSelection()?.toString()) return;
    openFullscreen();
  };

  // Keep the last good chart on screen while a newer source fails to parse.
  const showsSource = showSource || (failed && svg === null);
  const scalePercent = Math.round(scale * 100);

  return (
    <>
      <figure
        data-mermaid-source={source}
        className="group/mermaid my-3 overflow-hidden rounded-lg border border-line bg-surface"
      >
        <div
          role="group"
          aria-label="图表操作"
          className="flex items-center justify-end gap-1.5 border-b border-line/70 bg-subtle/50 px-2.5 py-1.5"
        >
          {svg && !showsSource ? (
            <button
              type="button"
              onClick={openFullscreen}
              aria-label="全屏查看图表"
              className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[10px] text-muted transition-colors hover:text-ink"
            >
              <Maximize2 className="h-3 w-3" aria-hidden />
              全屏
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setShowSource((value) => !value)}
            aria-pressed={showSource}
            className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[10px] text-muted transition-colors hover:text-ink"
          >
            <Code2 className="h-3 w-3" aria-hidden />
            {showSource ? "图表" : "源码"}
          </button>
        </div>
        {showsSource ? (
          <pre className="overflow-x-auto px-3 py-3 text-xs leading-5 text-inksoft">{source}</pre>
        ) : svg ? (
          <div
            onClick={handleInlineClick}
            className="flex cursor-zoom-in justify-center overflow-x-auto px-3 py-3 [&_svg]:h-auto [&_svg]:max-w-full"
            // Mermaid sanitises its own output (securityLevel: "strict").
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : (
          <div className="flex items-center gap-2 px-3 py-6 text-[11px] text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            正在渲染图表…
          </div>
        )}
        {failed && svg === null ? (
          <p className="border-t border-line px-3 py-2 text-[11px] text-muted">图表语法有误，已显示源码。</p>
        ) : null}
      </figure>

      <Dialog
        open={fullscreen && svg !== null}
        onOpenChange={(open) => {
          if (!open) closeFullscreen();
        }}
      >
        <DialogContent
          hideClose
          className="flex h-[88vh] max-h-[88vh] w-[calc(100vw-2rem)] max-w-[92vw] flex-col gap-0 p-0"
        >
          <DialogDescription className="sr-only">
            Mermaid 图表全屏预览，支持缩放与拖拽平移
          </DialogDescription>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
            <div className="flex min-w-0 items-baseline gap-2">
              <DialogTitle className="truncate text-sm font-medium text-inksoft">
                Mermaid 图表
              </DialogTitle>
              <span className="hidden shrink-0 text-[11px] text-muted sm:inline">
                · 拖拽平移，Ctrl + 滚轮缩放
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <div
                role="group"
                aria-label="缩放控制"
                className="inline-flex items-center rounded-md border border-line bg-surface p-0.5"
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label="缩小"
                      onClick={zoomOut}
                      disabled={scale <= MIN_SCALE}
                    >
                      <ZoomOut className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">缩小（-）</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="重置缩放"
                      onClick={resetZoom}
                      className="inline-flex h-6 min-w-12 items-center justify-center rounded px-1.5 text-xs font-medium tabular-nums text-inksoft transition-colors hover:bg-subtle hover:text-ink"
                    >
                      {scalePercent}%
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">重置为 100%（0）</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label="放大"
                      onClick={zoomIn}
                      disabled={scale >= MAX_SCALE}
                    >
                      <ZoomIn className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">放大（+）</TooltipContent>
                </Tooltip>
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2"
                    aria-label="适应窗口"
                    onClick={fitToViewport}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    适应
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">适应窗口大小</TooltipContent>
              </Tooltip>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭全屏"
                onClick={closeFullscreen}
              >
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          </div>
          <div
            ref={setViewportEl}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className={cn(
              "min-h-0 flex-1 overflow-auto bg-surface",
              dragging ? "cursor-grabbing select-none" : "cursor-grab",
            )}
          >
            <div className="flex min-h-full min-w-full w-max p-6">
              {svg ? (
                <div
                  data-testid="mermaid-fullscreen-stage"
                  data-scale={scalePercent}
                  style={
                    naturalSize
                      ? {
                          width: `${Math.round(naturalSize.width * scale)}px`,
                          height: `${Math.round(naturalSize.height * scale)}px`,
                        }
                      : {
                          transform: `scale(${scale})`,
                          transformOrigin: "center center",
                        }
                  }
                  className={cn(
                    "m-auto shrink-0",
                    naturalSize
                      ? "[&_svg]:block [&_svg]:!h-full [&_svg]:!w-full [&_svg]:!max-w-none"
                      : "[&_svg]:block [&_svg]:h-auto [&_svg]:max-w-full",
                  )}
                  // Mermaid sanitises its own output (securityLevel: "strict").
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              ) : null}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
});
