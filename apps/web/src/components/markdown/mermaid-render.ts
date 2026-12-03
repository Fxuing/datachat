import { cacheKeyFor, readCachedSvg, writeCachedSvg } from "./mermaid-cache";

interface MermaidApi {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, text: string) => Promise<{ svg: string }>;
}

interface MermaidPalette {
  surface: string;
  subtle: string;
  ink: string;
  line: string;
  lineStrong: string;
  muted: string;
  brandSoft: string;
  brandBorder: string;
  edgeLine: string;
  dropShadow: string;
}

const LIGHT_PALETTE: MermaidPalette = {
  surface: "rgb(255, 255, 255)",
  subtle: "rgb(244, 244, 245)",
  ink: "rgb(24, 24, 27)",
  line: "rgb(228, 228, 231)",
  lineStrong: "rgb(212, 212, 216)",
  muted: "rgb(113, 113, 122)",
  brandSoft: "rgb(238, 242, 255)",
  brandBorder: "rgb(199, 210, 254)",
  edgeLine: "rgb(161, 161, 170)",
  dropShadow: "drop-shadow(0px 1px 2px rgba(24, 24, 27, 0.06))",
};

const DARK_PALETTE_FALLBACK: MermaidPalette = {
  surface: "rgb(18, 18, 22)",
  subtle: "rgb(27, 27, 33)",
  ink: "rgb(245, 245, 246)",
  line: "rgb(42, 42, 50)",
  lineStrong: "rgb(68, 68, 78)",
  muted: "rgb(158, 158, 168)",
  brandSoft: "rgb(30, 27, 75)",
  brandBorder: "rgb(67, 56, 138)",
  edgeLine: "rgb(113, 113, 122)",
  dropShadow: "drop-shadow(0px 2px 4px rgba(0, 0, 0, 0.35))",
};

const MERMAID_THEME_CSS = [
  ".node rect, .cluster rect, rect.actor { rx: 8px; ry: 8px; }",
  ".edgeLabel .labelBkg { border-radius: 4px; }",
  ".cluster-label .nodeLabel { font-weight: 600; }",
].join("\n");

let configuredFor: boolean | null = null;
let exportSequence = 0;
let renderQueue: Promise<unknown> = Promise.resolve();

function cssColor(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  // Tokens are stored as "24 24 27" triples so Tailwind can add alpha.
  return raw ? `rgb(${raw.split(/\s+/).join(", ")})` : fallback;
}

function paletteFor(dark: boolean): MermaidPalette {
  if (!dark) {
    return LIGHT_PALETTE;
  }
  return {
    surface: cssColor("--surface", DARK_PALETTE_FALLBACK.surface),
    subtle: cssColor("--subtle", DARK_PALETTE_FALLBACK.subtle),
    ink: cssColor("--ink", DARK_PALETTE_FALLBACK.ink),
    line: cssColor("--line", DARK_PALETTE_FALLBACK.line),
    lineStrong: cssColor("--line-strong", DARK_PALETTE_FALLBACK.lineStrong),
    muted: cssColor("--muted", DARK_PALETTE_FALLBACK.muted),
    brandSoft: cssColor("--brand-soft", DARK_PALETTE_FALLBACK.brandSoft),
    brandBorder: DARK_PALETTE_FALLBACK.brandBorder,
    edgeLine: DARK_PALETTE_FALLBACK.edgeLine,
    dropShadow: DARK_PALETTE_FALLBACK.dropShadow,
  };
}

/** Map the app's design tokens onto mermaid's theme variables for light or dark theme. */
export function themeVariablesFor(dark: boolean): Record<string, string | number | boolean> {
  const palette = paletteFor(dark);
  const fontFamily =
    typeof window !== "undefined"
      ? window.getComputedStyle(document.body).fontFamily || "sans-serif"
      : "sans-serif";

  return {
    darkMode: dark,
    fontFamily,
    fontSize: "13px",
    radius: 8,
    strokeWidth: 1.25,
    useGradient: false,
    dropShadow: palette.dropShadow,
    background: palette.surface,
    mainBkg: palette.brandSoft,
    primaryColor: palette.brandSoft,
    primaryTextColor: palette.ink,
    primaryBorderColor: palette.brandBorder,
    secondaryColor: palette.subtle,
    secondaryTextColor: palette.ink,
    secondaryBorderColor: palette.lineStrong,
    tertiaryColor: palette.surface,
    tertiaryTextColor: palette.ink,
    tertiaryBorderColor: palette.line,
    lineColor: palette.edgeLine,
    arrowheadColor: palette.edgeLine,
    defaultLinkColor: palette.edgeLine,
    textColor: palette.ink,
    nodeBkg: palette.brandSoft,
    nodeBorder: palette.brandBorder,
    nodeTextColor: palette.ink,
    clusterBkg: palette.subtle,
    clusterBorder: palette.lineStrong,
    edgeLabelBackground: palette.surface,
    titleColor: palette.ink,
    // ER diagrams
    rowOdd: palette.surface,
    rowEven: palette.subtle,
    // state diagrams
    stateBkg: palette.brandSoft,
    labelBackgroundColor: palette.surface,
    transitionColor: palette.edgeLine,
    transitionLabelColor: palette.ink,
    compositeBackground: palette.surface,
    // sequence diagrams
    actorBkg: palette.brandSoft,
    actorBorder: palette.brandBorder,
    actorLineColor: palette.lineStrong,
    actorTextColor: palette.ink,
    signalColor: palette.edgeLine,
    signalTextColor: palette.ink,
    labelBoxBkgColor: palette.subtle,
    labelBoxBorderColor: palette.lineStrong,
    labelTextColor: palette.ink,
    noteBkgColor: palette.subtle,
    noteBorderColor: palette.lineStrong,
    noteTextColor: palette.ink,
    activationBkgColor: palette.subtle,
    activationBorderColor: palette.brandBorder,
  };
}

function enqueueRender<T>(task: () => Promise<T>): Promise<T> {
  const next = renderQueue.then(task, task);
  renderQueue = next.catch(() => undefined);
  return next;
}

/**
 * Render a Mermaid source into SVG for the requested theme (`dark` vs `light`).
 * Mermaid is dynamically imported on demand (~1 MB) and calls are serialized
 * because mermaid holds global singleton config across renders.
 */
export async function renderMermaidSvg(
  source: string,
  options: { dark: boolean; id?: string },
): Promise<string> {
  const key = cacheKeyFor(options.dark, source);
  const cached = readCachedSvg(key);
  if (cached) return cached;

  return await enqueueRender(async () => {
    const cachedInQueue = readCachedSvg(key);
    if (cachedInQueue) return cachedInQueue;

    const { default: mermaid } = (await import("mermaid")) as { default: MermaidApi };
    if (configuredFor !== options.dark) {
      mermaid.initialize({
        startOnLoad: false,
        // Sanitise labels, no click handlers or raw HTML from model output.
        securityLevel: "strict",
        theme: "base",
        look: "neo",
        darkMode: options.dark,
        themeVariables: themeVariablesFor(options.dark),
        themeCSS: MERMAID_THEME_CSS,
        flowchart: {
          curve: "basis",
          padding: 14,
          nodeSpacing: 36,
          rankSpacing: 44,
        },
        er: {
          entityPadding: 14,
          fontSize: 12,
        },
        sequence: {
          actorMargin: 44,
          boxMargin: 10,
          messageMargin: 34,
          height: 46,
        },
      });
      configuredFor = options.dark;
    }

    const renderId = options.id ?? `mermaid-export-svg-${++exportSequence}`;
    try {
      const { svg } = await mermaid.render(renderId, source);
      writeCachedSvg(key, svg);
      return svg;
    } catch (error) {
      // Mermaid leaves its measuring node behind when the grammar is wrong.
      if (typeof document !== "undefined") {
        document.getElementById(`d${renderId}`)?.remove();
      }
      throw error;
    }
  });
}
