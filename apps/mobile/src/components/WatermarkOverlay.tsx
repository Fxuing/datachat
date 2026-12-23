import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { buildWatermarkLines, buildWatermarkSvg } from "@datachat/client-core";
import type { MeResponse } from "../lib/api";
import { mobileQueryKeys } from "../lib/query";
import { useBranding } from "./BrandingProvider";

/**
 * Global non-interactive watermark overlay driven by server `/api/public/branding`
 * watermark config and the in-memory session user. Uses MutationObserver to
 * self-heal if removed from the DOM.
 */
export function WatermarkOverlay() {
  const { watermark } = useBranding();
  const queryClient = useQueryClient();
  const [remountKey, setRemountKey] = useState(0);

  const subscribeMe = useCallback(
    (onStoreChange: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryKey[0] === mobileQueryKeys.me[0]) {
          onStoreChange();
        }
      }),
    [queryClient],
  );

  const getMeSnapshot = useCallback(
    () => queryClient.getQueryData<MeResponse>(mobileQueryKeys.me)?.user ?? null,
    [queryClient],
  );

  const user = useSyncExternalStore(subscribeMe, getMeSnapshot, () => null);

  const lines = useMemo(
    () => (watermark.enabled ? buildWatermarkLines(watermark, user) : []),
    [watermark, user],
  );

  const tile = useMemo(() => {
    if (!watermark.enabled || lines.length === 0) return null;
    return buildWatermarkSvg({
      lines,
      fontSize: watermark.fontSize,
      angle: watermark.angle,
      opacity: watermark.opacity,
      gapX: watermark.gapX,
      gapY: watermark.gapY,
      color: "#18181b",
    });
  }, [
    watermark.enabled,
    watermark.fontSize,
    watermark.angle,
    watermark.opacity,
    watermark.gapX,
    watermark.gapY,
    lines,
  ]);

  const overlayStyle = useMemo<CSSProperties | null>(() => {
    if (!tile) return null;
    return {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      userSelect: "none",
      zIndex: "70",
      backgroundImage: tile.dataUri,
      backgroundRepeat: "repeat",
      backgroundSize: `${tile.width}px ${tile.height}px`,
      backgroundPosition: "0 0",
    };
  }, [tile]);

  useEffect(() => {
    if (!watermark.enabled || !overlayStyle || typeof document === "undefined" || !document.body) {
      return;
    }
    const parent = document.body;
    const node = document.createElement("div");

    const apply = () => {
      node.setAttribute("data-testid", "page-watermark");
      node.setAttribute("aria-hidden", "true");
      node.style.cssText = "";
      Object.assign(node.style, overlayStyle);
    };

    apply();
    parent.appendChild(node);

    let disposed = false;
    if (typeof MutationObserver === "undefined") {
      return () => {
        disposed = true;
        if (node.isConnected) node.remove();
      };
    }

    const observer = new MutationObserver((mutations) => {
      if (disposed) return;
      const wasRemoved =
        !node.isConnected ||
        mutations.some(
          (m) => m.type === "childList" && Array.from(m.removedNodes).includes(node),
        );
      if (wasRemoved) {
        disposed = true;
        observer.disconnect();
        setRemountKey((prev) => prev + 1);
        return;
      }
      if (mutations.some((m) => m.type === "attributes" && m.target === node)) {
        observer.disconnect();
        try {
          apply();
        } finally {
          if (!disposed) {
            observer.observe(node, { attributes: true });
            observer.observe(parent, { childList: true });
          }
        }
      }
    });

    observer.observe(node, { attributes: true });
    observer.observe(parent, { childList: true });

    return () => {
      disposed = true;
      observer.disconnect();
      if (node.isConnected) node.remove();
    };
  }, [watermark.enabled, overlayStyle, remountKey]);

  return null;
}
