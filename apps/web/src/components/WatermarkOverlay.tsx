import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MeResponse } from "../lib/api";
import { useBranding } from "../lib/branding";
import { queryKeys } from "../lib/query";
import { useTheme } from "../lib/theme";
import { buildWatermarkLines, buildWatermarkSvg } from "../lib/watermark";

const WATERMARK_Z_INDEX = "70";

/**
 * Global non-interactive watermark overlay rendered above page content and modals.
 * Reads runtime config from BrandingProvider and passively observes cached session
 * user info without triggering authenticated fetches on public routes.
 *
 * The DOM element is managed outside React's JSX tree so DevTools node deletion can
 * safely trigger a clean remount without React throwing NotFoundError on reconciliation.
 */
export function WatermarkOverlay() {
  const { watermark } = useBranding();
  const { theme } = useTheme();
  const queryClient = useQueryClient();
  const [remountKey, setRemountKey] = useState(0);

  const subscribeMe = useCallback(
    (onStoreChange: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryKey[0] === queryKeys.me[0]) {
          onStoreChange();
        }
      }),
    [queryClient],
  );

  const getMeSnapshot = useCallback(
    () => queryClient.getQueryData<MeResponse>(queryKeys.me)?.user ?? null,
    [queryClient],
  );

  const user = useSyncExternalStore(subscribeMe, getMeSnapshot, () => null);

  const lines = useMemo(
    () => (watermark.enabled ? buildWatermarkLines(watermark, user) : []),
    [watermark, user],
  );

  const color = theme === "dark" ? "#f5f5f6" : "#18181b";

  const tile = useMemo(() => {
    if (!watermark.enabled || lines.length === 0) return null;
    return buildWatermarkSvg({
      lines,
      fontSize: watermark.fontSize,
      angle: watermark.angle,
      opacity: watermark.opacity,
      gapX: watermark.gapX,
      gapY: watermark.gapY,
      color,
    });
  }, [
    watermark.enabled,
    watermark.fontSize,
    watermark.angle,
    watermark.opacity,
    watermark.gapX,
    watermark.gapY,
    lines,
    color,
  ]);

  const overlayStyle = useMemo<CSSProperties | null>(() => {
    if (!tile) return null;
    return {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      userSelect: "none",
      zIndex: WATERMARK_Z_INDEX,
      backgroundImage: tile.dataUri,
      backgroundRepeat: "repeat",
      backgroundSize: `${tile.width}px ${tile.height}px`,
      backgroundPosition: "0 0",
    };
  }, [tile]);

  useEffect(() => {
    if (
      !watermark.enabled ||
      !overlayStyle ||
      typeof document === "undefined" ||
      !document.body
    ) {
      return;
    }

    const parent = document.body;
    const node = document.createElement("div");

    const applyAttributesAndStyle = () => {
      node.removeAttribute("hidden");
      node.removeAttribute("class");
      node.setAttribute("data-testid", "page-watermark");
      node.setAttribute("aria-hidden", "true");
      node.style.cssText = "";
      Object.assign(node.style, overlayStyle);
    };

    applyAttributesAndStyle();
    parent.appendChild(node);

    let disposed = false;
    if (typeof MutationObserver === "undefined") {
      return () => {
        disposed = true;
        if (node.isConnected) node.remove();
      };
    }

    const observe = () => {
      observer.observe(node, { attributes: true });
      observer.observe(parent, { childList: true });
    };

    const observer = new MutationObserver((mutations) => {
      if (disposed) return;

      const wasRemoved =
        !node.isConnected ||
        mutations.some(
          (mutation) =>
            mutation.type === "childList" &&
            Array.from(mutation.removedNodes).includes(node),
        );

      if (wasRemoved) {
        disposed = true;
        observer.disconnect();
        setRemountKey((prev) => prev + 1);
        return;
      }

      if (mutations.some((mutation) => mutation.type === "attributes" && mutation.target === node)) {
        observer.disconnect();
        try {
          applyAttributesAndStyle();
        } finally {
          if (!disposed) observe();
        }
      }
    });

    observe();
    return () => {
      disposed = true;
      observer.disconnect();
      if (node.isConnected) {
        node.remove();
      }
    };
  }, [watermark.enabled, overlayStyle, remountKey]);

  return null;
}
