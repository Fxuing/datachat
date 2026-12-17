import { artifactImageUrl, getArtifact, getReport } from "../api";
import { chartOptionFromSpec, chartTitleFromSpec } from "../../components/chat/ChartCard";
import { renderChartOptionToPng } from "../../components/chat/EChart";
import { ChartCard } from "../../components/chat/ChartCard";
import { MermaidDiagram } from "../../components/markdown/MermaidDiagram";
import { buildOffscreenReportArticle } from "../report-offscreen-export";
import { parseDataUrlBase64, rasterizeSvgToPng } from "./dom-capture";
import { registerVisualRenderer } from "./registry";
import { VisualCaptureClientError, type VisualCaptureSnapshot } from "./types";

let initialized = false;

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    } else {
      setTimeout(resolve, 16);
    }
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new VisualCaptureClientError("CAPTURE_ABORTED", "截图已中止");
  }
}

async function fetchImageSnapshot(url: string, signal?: AbortSignal): Promise<VisualCaptureSnapshot> {
  const response = await fetch(url, { credentials: "include", signal });
  if (!response.ok) {
    throw new VisualCaptureClientError("ARTIFACT_IMAGE_FAILED", "获取图片失败");
  }
  const blob = await response.blob();
  const dataUrl = await new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
  const parsed = dataUrl ? parseDataUrlBase64(dataUrl) : null;
  if (!parsed) {
    throw new VisualCaptureClientError("ARTIFACT_IMAGE_FAILED", "图片编码解析失败");
  }
  return parsed;
}

/** Register all built-in DataChat visual renderers idempotently. */
export function ensureBuiltinVisualRenderers(): void {
  if (initialized) return;
  initialized = true;

  registerVisualRenderer("artifact:chart", async (ctx) => {
    if (ctx.target.kind !== "artifact") {
      throw new VisualCaptureClientError("INVALID_TARGET", "目标类型不匹配");
    }
    const artifactId = ctx.target.artifactId;
    const liveChart = ctx.streamCharts.find((item) => item.chartArtifactId === artifactId);
    let spec: unknown = liveChart?.spec;
    let points: number | undefined = liveChart?.points;
    const title: string | undefined = liveChart?.title;

    if (spec === undefined) {
      const detail = await getArtifact(artifactId);
      throwIfAborted(ctx.options.signal);
      spec = detail.spec;
      points = detail.rowCount;
    }

    const option = chartOptionFromSpec(spec);
    if (!option) {
      throw new VisualCaptureClientError("CHART_SPEC_INVALID", "图表配置无效");
    }
    const resolvedTitle = title?.trim() || chartTitleFromSpec(spec);

    let readyResolve: (() => void) | undefined;
    let isReady = false;
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });

    const width = ctx.options.width ?? 720;
    const mount = await ctx.mountReact(
      <ChartCard
        title={resolvedTitle}
        option={option}
        points={points}
        disableAnimation
        onChartReady={(ready) => {
          if (ready && !isReady) {
            isReady = true;
            readyResolve?.();
          }
        }}
      />,
      { width, theme: ctx.options.theme },
    );

    try {
      await Promise.race([
        readyPromise,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_500);
          ctx.options.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        }),
      ]);
      throwIfAborted(ctx.options.signal);
      await nextAnimationFrame();

      const cardEl = (mount.container.firstElementChild as HTMLElement | null) ?? mount.container;
      try {
        return await ctx.captureDom(cardEl, { width });
      } catch {
        const fallback = renderChartOptionToPng(option, {
          width,
          height: ctx.options.height ?? 340,
        });
        const parsed = fallback ? parseDataUrlBase64(fallback.dataUrl) : null;
        if (!parsed) {
          throw new VisualCaptureClientError("CAPTURE_FAILED", "图表离屏截图失败");
        }
        return { ...parsed, width: fallback!.width, height: fallback!.height };
      }
    } finally {
      mount.unmount();
    }
  });

  registerVisualRenderer("artifact:image", async (ctx) => {
    if (ctx.target.kind !== "artifact") {
      throw new VisualCaptureClientError("INVALID_TARGET", "目标类型不匹配");
    }
    return fetchImageSnapshot(artifactImageUrl(ctx.target.artifactId), ctx.options.signal);
  });

  registerVisualRenderer("mermaid", async (ctx) => {
    if (ctx.target.kind !== "mermaid") {
      throw new VisualCaptureClientError("INVALID_TARGET", "目标类型不匹配");
    }
    let settle: ((result: { status: "ready" | "error"; error?: string }) => void) | undefined;
    const settled = new Promise<{ status: "ready" | "error"; error?: string }>((resolve) => {
      settle = resolve;
    });

    const width = ctx.options.width ?? 720;
    const mount = await ctx.mountReact(
      <MermaidDiagram
        source={ctx.target.source}
        immediate
        onRenderState={(state) => settle?.(state)}
      />,
      { width, theme: ctx.options.theme },
    );

    try {
      const renderState = await Promise.race([
        settled,
        new Promise<{ status: "ready" | "error"; error?: string }>((resolve) => {
          const timer = setTimeout(
            () => resolve({ status: "error", error: "Mermaid 渲染超时" }),
            6_000,
          );
          ctx.options.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve({ status: "error", error: "截图已中止" });
            },
            { once: true },
          );
        }),
      ]);
      throwIfAborted(ctx.options.signal);

      if (renderState.status === "error") {
        throw new VisualCaptureClientError(
          "MERMAID_SYNTAX_ERROR",
          renderState.error ?? "Mermaid 图表语法错误，无法渲染",
        );
      }

      await nextAnimationFrame();
      const figureEl = (mount.container.firstElementChild as HTMLElement | null) ?? mount.container;
      try {
        return await ctx.captureDom(figureEl, { width });
      } catch {
        const svgEl = figureEl.querySelector("svg");
        if (!svgEl) {
          throw new VisualCaptureClientError("CAPTURE_FAILED", "未找到渲染后的 Mermaid SVG");
        }
        return await rasterizeSvgToPng(svgEl.outerHTML, { width });
      }
    } finally {
      mount.unmount();
    }
  });

  registerVisualRenderer("report", async (ctx) => {
    if (ctx.target.kind !== "report") {
      throw new VisualCaptureClientError("INVALID_TARGET", "目标类型不匹配");
    }
    const { report } = await getReport(ctx.target.reportId);
    throwIfAborted(ctx.options.signal);
    const { article, cleanup } = await buildOffscreenReportArticle(report);
    const width = ctx.options.width ?? 820;

    // Style the offscreen article as clean white report paper so DOM capture produces crisp output.
    article.style.width = `${width}px`;
    article.style.padding = "28px 32px";
    article.style.backgroundColor = "#ffffff";
    article.style.color = "#18181b";

    const mount = await ctx.mountReact(null, { width, theme: "light" });
    try {
      mount.container.appendChild(article);
      await nextAnimationFrame();
      return await ctx.captureDom(article, {
        width,
        height: ctx.options.height,
        backgroundColor: "#ffffff",
      });
    } finally {
      cleanup();
      mount.unmount();
    }
  });
}
