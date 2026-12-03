import { createContext, useContext } from "react";

export interface WatermarkConfig {
  enabled: boolean;
  text: string;
  showUser: boolean;
  showTime: boolean;
  opacity: number;
  fontSize: number;
  angle: number;
  gapX: number;
  gapY: number;
}

export interface AppBranding {
  title: string;
  subtitle: string;
  iconUrl: string;
  faviconUrl: string;
  watermark: WatermarkConfig;
}

export const DEFAULT_WATERMARK: WatermarkConfig = {
  enabled: false,
  text: "DataChat",
  showUser: true,
  showTime: false,
  opacity: 0.08,
  fontSize: 14,
  angle: -24,
  gapX: 220,
  gapY: 150,
};

export const DEFAULT_BRANDING: AppBranding = {
  title: "DataChat",
  subtitle: "数据工作台",
  iconUrl: "/logo.svg",
  faviconUrl: "/favicon.svg",
  watermark: DEFAULT_WATERMARK,
};

const STORAGE_KEY = "datachat.branding";

function clampNumber(value: unknown, min: number, max: number, fallback: number, round = false): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(max, Math.max(min, value));
  return round ? Math.round(clamped) : clamped;
}

export function normalizeWatermark(raw: unknown, fallbackTitle: string): WatermarkConfig {
  const defaultText = fallbackTitle || DEFAULT_WATERMARK.text;
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_WATERMARK, text: defaultText };
  }
  const record = raw as Record<string, unknown>;
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : DEFAULT_WATERMARK.enabled,
    text:
      typeof record.text === "string" && record.text.trim()
        ? record.text.trim()
        : defaultText,
    showUser: typeof record.showUser === "boolean" ? record.showUser : DEFAULT_WATERMARK.showUser,
    showTime: typeof record.showTime === "boolean" ? record.showTime : DEFAULT_WATERMARK.showTime,
    opacity: clampNumber(record.opacity, 0.02, 0.5, DEFAULT_WATERMARK.opacity),
    fontSize: clampNumber(record.fontSize, 10, 48, DEFAULT_WATERMARK.fontSize, true),
    angle: clampNumber(record.angle, -90, 90, DEFAULT_WATERMARK.angle, true),
    gapX: clampNumber(record.gapX, 80, 600, DEFAULT_WATERMARK.gapX, true),
    gapY: clampNumber(record.gapY, 60, 600, DEFAULT_WATERMARK.gapY, true),
  };
}

export function isSafeAssetUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeBranding(raw: unknown): AppBranding {
  if (!raw || typeof raw !== "object") return DEFAULT_BRANDING;
  const record = raw as Record<string, unknown>;
  const title =
    typeof record.title === "string" && record.title.trim()
      ? record.title.trim()
      : DEFAULT_BRANDING.title;
  const subtitle =
    typeof record.subtitle === "string" && record.subtitle.trim()
      ? record.subtitle.trim()
      : DEFAULT_BRANDING.subtitle;
  const iconUrl = isSafeAssetUrl(record.iconUrl)
    ? record.iconUrl.trim()
    : DEFAULT_BRANDING.iconUrl;
  const faviconUrl = isSafeAssetUrl(record.faviconUrl)
    ? record.faviconUrl.trim()
    : DEFAULT_BRANDING.faviconUrl;
  const watermark = normalizeWatermark(record.watermark, title);
  return { title, subtitle, iconUrl, faviconUrl, watermark };
}

export function readCachedBranding(): AppBranding | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return normalizeBranding(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeCachedBranding(branding: AppBranding): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(branding));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function applyDocumentBranding(branding: AppBranding): void {
  if (typeof document === "undefined") return;
  document.title = branding.title;

  const updateLink = (rel: string, href: string) => {
    let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
    if (!link) {
      link = document.createElement("link");
      link.rel = rel;
      document.head.appendChild(link);
    }
    link.href = href;
    if (rel === "icon") {
      if (href.toLowerCase().split("?")[0]?.endsWith(".svg")) {
        link.type = "image/svg+xml";
      } else {
        link.removeAttribute("type");
      }
    }
  };

  updateLink("icon", branding.faviconUrl);
  updateLink("apple-touch-icon", branding.iconUrl);
}

export const BrandingContext = createContext<AppBranding>(DEFAULT_BRANDING);

export function useBranding(): AppBranding {
  return useContext(BrandingContext);
}
