import type { WatermarkConfig } from "./branding.js";

export interface WatermarkUser {
  username: string;
  displayName: string | null;
}

export interface WatermarkSvgOptions {
  lines: string[];
  fontSize: number;
  angle: number;
  opacity: number;
  gapX: number;
  gapY: number;
  color: string;
}

export interface WatermarkTile {
  svg: string;
  dataUri: string;
  width: number;
  height: number;
}

const MAX_TEXT_LINES = 3;
const WIDE_CHAR_RE = /[\u2e80-\uffff]/;

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

/** Strip ASCII control chars and escape XML metacharacters for SVG text nodes. */
export function escapeXml(value: string): string {
  return stripControlChars(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Format a local calendar date as YYYY-MM-DD for watermark stamps. */
export function formatWatermarkDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Format the current session user as "displayName (username)" or "username". */
export function formatWatermarkUser(user?: WatermarkUser | null): string | null {
  if (!user) return null;
  const username = user.username.trim();
  const displayName = user.displayName?.trim() ?? "";
  if (!username && !displayName) return null;
  if (displayName && username && displayName !== username) {
    return `${displayName} (${username})`;
  }
  return displayName || username;
}

/** Build ordered watermark text lines from config, optional user, and date. */
export function buildWatermarkLines(
  config: Pick<WatermarkConfig, "text" | "showUser" | "showTime">,
  user?: WatermarkUser | null,
  now: Date = new Date(),
): string[] {
  const baseLines = config.text
    .split(/\\n|\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_TEXT_LINES);

  const metaParts: string[] = [];
  if (config.showUser) {
    const formattedUser = formatWatermarkUser(user);
    if (formattedUser) metaParts.push(formattedUser);
  }
  if (config.showTime) {
    metaParts.push(formatWatermarkDate(now));
  }

  if (metaParts.length > 0) {
    baseLines.push(metaParts.join(" · "));
  }
  return baseLines;
}

function estimateLineWidth(line: string, fontSize: number): number {
  let width = 0;
  for (const ch of line) {
    width += WIDE_CHAR_RE.test(ch) ? fontSize : fontSize * 0.62;
  }
  return width;
}

/** Build a 2x2 staggered repeating SVG tile sized so rotated text never clips. */
export function buildWatermarkSvg({
  lines,
  fontSize,
  angle,
  opacity,
  gapX,
  gapY,
  color,
}: WatermarkSvgOptions): WatermarkTile {
  const safeLines = lines.length > 0 ? lines : [""];
  const secondarySize = Math.max(10, Math.round(fontSize * 0.86));
  const lineGap = Math.max(4, Math.round(fontSize * 0.35));

  const lineSpecs = safeLines.map((line, index) => {
    const size = index === 0 ? fontSize : secondarySize;
    return {
      text: escapeXml(line),
      size,
      width: estimateLineWidth(line, size),
    };
  });

  const blockWidth = Math.max(
    fontSize * 2,
    ...lineSpecs.map((spec) => spec.width),
  );
  const blockHeight =
    lineSpecs.reduce((sum, spec) => sum + spec.size, 0) +
    Math.max(0, lineSpecs.length - 1) * lineGap;

  const rad = (Math.abs(angle) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotW = blockWidth * cos + blockHeight * sin;
  const rotH = blockWidth * sin + blockHeight * cos;

  const cellW = Math.max(gapX, Math.ceil(rotW) + 32);
  const cellH = Math.max(gapY, Math.ceil(rotH) + 32);
  const width = cellW * 2;
  const height = cellH * 2;

  const topOffset = -blockHeight / 2;
  let cursorY = topOffset;
  const textNodes = lineSpecs
    .map((spec, index) => {
      const y = Number((cursorY + spec.size * 0.82).toFixed(2));
      cursorY += spec.size + lineGap;
      const fontWeight = index === 0 ? "500" : "400";
      return `<text x="0" y="${y}" font-size="${spec.size}" font-weight="${fontWeight}">${spec.text}</text>`;
    })
    .join("");

  const safeColor = escapeXml(color);
  const renderStamp = (cx: number, cy: number) =>
    `<g transform="translate(${cx} ${cy}) rotate(${angle})" fill="${safeColor}" fill-opacity="${opacity}" font-family="system-ui,-apple-system,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif" text-anchor="middle">${textNodes}</g>`;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    renderStamp(cellW * 0.5, cellH * 0.5) +
    renderStamp(cellW * 1.5, cellH * 1.5) +
    `</svg>`;

  const encodedSvg = encodeURIComponent(svg).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return {
    svg,
    dataUri: `url("data:image/svg+xml,${encodedSvg}")`,
    width,
    height,
  };
}
