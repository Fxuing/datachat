import { createContext, useContext } from "react";
import {
  DEFAULT_BRANDING,
  normalizeBranding,
  type AppBranding,
} from "@datachat/client-core";

export {
  DEFAULT_BRANDING,
  DEFAULT_WATERMARK,
  isSafeAssetUrl,
  normalizeBranding,
  normalizeWatermark,
  type AppBranding,
  type WatermarkConfig,
} from "@datachat/client-core";

const STORAGE_KEY = "datachat.branding";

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
