import {
  VisualCaptureClientError,
  type DomCaptureOptions,
  type VisualCaptureMimeType,
  type VisualCaptureSnapshot,
} from "./types";

const MAX_CAPTURE_WIDTH = 1600;
const MAX_CAPTURE_HEIGHT = 2400;
const TARGET_MAX_IMAGE_BYTES = 1_800_000;
const CANVAS_ATTR = "data-dc-capture-canvas-id";

export function parseDataUrlBase64(dataUrl: string): {
  mimeType: VisualCaptureMimeType;
  dataBase64: string;
} | null {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUrl.trim(),
  );
  if (!match?.[1] || !match[2]) return null;
  const mimeType = match[1].toLowerCase() as VisualCaptureMimeType;
  const dataBase64 = match[2].replace(/\s+/g, "");
  if (!dataBase64) return null;
  return { mimeType, dataBase64 };
}

function estimateBase64Bytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function ensureCanvas2DAvailable(): void {
  if (typeof document === "undefined") {
    throw new VisualCaptureClientError("CANVAS_UNAVAILABLE", "当前环境无 DOM，无法执行截图");
  }
  const probe = document.createElement("canvas");
  if (typeof probe.getContext !== "function" || !probe.getContext("2d")) {
    throw new VisualCaptureClientError("CANVAS_UNAVAILABLE", "当前环境不支持 Canvas 2D 截图");
  }
}

function defaultSurfaceBackground(): string {
  if (typeof window === "undefined" || typeof document === "undefined") return "#ffffff";
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
  if (raw) return `rgb(${raw.split(/\s+/).join(", ")})`;
  return document.documentElement.classList.contains("dark") ? "#121216" : "#ffffff";
}

function replaceTaggedCanvasesInClone(
  clonedRoot: Node,
  snapshotById: Map<string, { dataUrl: string; width: number; height: number }>,
): void {
  if (!(clonedRoot instanceof HTMLElement)) return;
  const nodes: HTMLElement[] = [];
  if (clonedRoot.hasAttribute(CANVAS_ATTR)) {
    nodes.push(clonedRoot);
  }
  nodes.push(...Array.from(clonedRoot.querySelectorAll<HTMLElement>(`[${CANVAS_ATTR}]`)));

  for (const node of nodes) {
    const id = node.getAttribute(CANVAS_ATTR);
    if (!id) continue;
    const entry = snapshotById.get(id);
    if (!entry) continue;

    const img = clonedRoot.ownerDocument.createElement("img");
    img.src = entry.dataUrl;
    img.alt = "";
    img.className = node.className;
    const existingStyle = node.getAttribute("style");
    if (existingStyle) img.setAttribute("style", existingStyle);
    if (!img.style.width && entry.width > 0) img.style.width = `${entry.width}px`;
    if (!img.style.height && entry.height > 0) img.style.height = `${entry.height}px`;
    img.style.display = img.style.display || "block";
    node.replaceWith(img);
  }
}

async function compressDataUrlIfNeeded(
  dataUrl: string,
  width: number,
  height: number,
): Promise<VisualCaptureSnapshot> {
  const parsed = parseDataUrlBase64(dataUrl);
  if (!parsed) {
    throw new VisualCaptureClientError("CAPTURE_FAILED", "生成的截图数据无效");
  }
  if (estimateBase64Bytes(parsed.dataBase64) <= TARGET_MAX_IMAGE_BYTES) {
    return { ...parsed, width, height };
  }

  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new VisualCaptureClientError("CAPTURE_FAILED", "截图压缩解码失败"));
    img.src = dataUrl;
  });

  const targetWidth = Math.min(1280, image.naturalWidth || width);
  const ratio = targetWidth / Math.max(1, image.naturalWidth || width);
  const targetHeight = Math.max(1, Math.round((image.naturalHeight || height) * ratio));

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { ...parsed, width, height };
  }
  ctx.drawImage(image, 0, 0, targetWidth, targetHeight);

  for (const candidateType of ["image/webp", "image/jpeg"] as const) {
    const compressedUrl = canvas.toDataURL(candidateType, 0.88);
    const compressed = parseDataUrlBase64(compressedUrl);
    if (compressed && estimateBase64Bytes(compressed.dataBase64) <= TARGET_MAX_IMAGE_BYTES) {
      return {
        ...compressed,
        width: targetWidth,
        height: targetHeight,
      };
    }
  }

  return { ...parsed, width, height };
}

/**
 * Capture any DOM subtree into a PNG/WebP snapshot.
 * Supports optional WebGL/Canvas snapshot substitution so cards like Mapbox GL
 * never render blank canvases while keeping DOM overlays (titles, legends, markers).
 */
export async function captureDomElement(
  element: HTMLElement,
  options: DomCaptureOptions = {},
): Promise<VisualCaptureSnapshot> {
  ensureCanvas2DAvailable();

  const rect = element.getBoundingClientRect();
  const measuredWidth = Math.max(1, Math.round(options.width ?? (rect.width || element.clientWidth || 720)));
  const measuredHeight = Math.max(
    1,
    Math.round(options.height ?? (rect.height || element.clientHeight || 400)),
  );
  const clampedWidth = Math.min(measuredWidth, MAX_CAPTURE_WIDTH);
  const clampedHeight = Math.min(measuredHeight, MAX_CAPTURE_HEIGHT);
  const scale = Math.min(1.5, MAX_CAPTURE_WIDTH / clampedWidth, MAX_CAPTURE_HEIGHT / clampedHeight);

  const snapshotById = new Map<string, { dataUrl: string; width: number; height: number }>();
  const taggedCanvases: HTMLCanvasElement[] = [];

  if (options.snapshotCanvases) {
    const rawSnapshots = await options.snapshotCanvases(element);
    let seq = 0;
    for (const [canvas, dataUrl] of rawSnapshots) {
      if (!dataUrl || !dataUrl.startsWith("data:image/")) continue;
      const id = `dc-cap-${++seq}`;
      const canvasRect = canvas.getBoundingClientRect();
      canvas.setAttribute(CANVAS_ATTR, id);
      taggedCanvases.push(canvas);
      snapshotById.set(id, {
        dataUrl,
        width: Math.round(canvasRect.width || canvas.clientWidth || canvas.width),
        height: Math.round(canvasRect.height || canvas.clientHeight || canvas.height),
      });
    }
  }

  try {
    const { domToPng } = await import("modern-screenshot");
    const dataUrl = await domToPng(element, {
      width: clampedWidth,
      height: clampedHeight,
      scale,
      backgroundColor: options.backgroundColor ?? defaultSurfaceBackground(),
      ...(snapshotById.size > 0
        ? {
            onCloneNode: (cloned) => {
              replaceTaggedCanvasesInClone(cloned, snapshotById);
            },
          }
        : {}),
    });
    return await compressDataUrlIfNeeded(dataUrl, clampedWidth, clampedHeight);
  } catch (error) {
    if (error instanceof VisualCaptureClientError) throw error;
    throw new VisualCaptureClientError(
      "CAPTURE_FAILED",
      error instanceof Error ? error.message : "页面元素截图失败",
    );
  } finally {
    for (const canvas of taggedCanvases) {
      canvas.removeAttribute(CANVAS_ATTR);
    }
  }
}

/** Rasterize an SVG markup string into a PNG snapshot via an offscreen Image + Canvas. */
export async function rasterizeSvgToPng(
  svgMarkup: string,
  options: { width?: number; height?: number; backgroundColor?: string } = {},
): Promise<VisualCaptureSnapshot> {
  ensureCanvas2DAvailable();
  const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new VisualCaptureClientError("CAPTURE_FAILED", "SVG 光栅化失败"));
      img.src = url;
    });
    const rawW = options.width ?? (image.naturalWidth || 720);
    const rawH = options.height ?? (image.naturalHeight || 420);
    const scale = Math.min(2, MAX_CAPTURE_WIDTH / Math.max(1, rawW), MAX_CAPTURE_HEIGHT / Math.max(1, rawH));
    const width = Math.max(1, Math.round(rawW * scale));
    const height = Math.max(1, Math.round(rawH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new VisualCaptureClientError("CANVAS_UNAVAILABLE", "无法获取 Canvas 2D 上下文");
    }
    ctx.fillStyle = options.backgroundColor ?? defaultSurfaceBackground();
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/png");
    return await compressDataUrlIfNeeded(dataUrl, width, height);
  } finally {
    URL.revokeObjectURL(url);
  }
}
