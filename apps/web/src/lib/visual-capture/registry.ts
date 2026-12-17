import { useEffect, useRef } from "react";
import type { VisualCaptureTarget } from "@datachat/shared";
import type { LiveVisualTargetHandle, OffscreenVisualRenderer } from "./types";

const liveTargets = new Map<string, LiveVisualTargetHandle>();
const offscreenRenderers = new Map<string, OffscreenVisualRenderer>();

/** Stable lookup key for matching a capture target against mounted live UI cards. */
export function targetKeyFor(target: VisualCaptureTarget): string {
  switch (target.kind) {
    case "artifact":
      return `artifact:${target.artifactId}`;
    case "report":
      return `report:${target.reportId}`;
    case "mermaid":
      return `mermaid:${target.source.trim()}`;
    case "custom":
      return `custom:${target.renderer}`;
  }
}

export function registerLiveVisualTarget(
  key: string,
  handle: LiveVisualTargetHandle,
): () => void {
  liveTargets.set(key, handle);
  return () => {
    if (liveTargets.get(key) === handle) {
      liveTargets.delete(key);
    }
  };
}

export function getLiveVisualTarget(key: string): LiveVisualTargetHandle | undefined {
  return liveTargets.get(key);
}

/**
 * React hook for any visualization card (ECharts, Mapbox, custom cards, etc.)
 * to opt into live DOM visual capture. Passing `null` disables registration.
 */
export function useVisualCaptureTarget(
  key: string | null | undefined,
  handle: LiveVisualTargetHandle,
): void {
  const latestRef = useRef(handle);
  latestRef.current = handle;

  useEffect(() => {
    if (!key) return;
    const proxy: LiveVisualTargetHandle = {
      getElement: () => latestRef.current.getElement(),
      ...(latestRef.current.waitUntilReady
        ? { waitUntilReady: (signal) => latestRef.current.waitUntilReady!(signal) }
        : {}),
      ...(latestRef.current.snapshotCanvases
        ? { snapshotCanvases: (root) => latestRef.current.snapshotCanvases!(root) }
        : {}),
      ...(latestRef.current.capture
        ? { capture: (options) => latestRef.current.capture!(options) }
        : {}),
    };
    return registerLiveVisualTarget(key, proxy);
  }, [key]);
}

/**
 * Register an offscreen renderer for a target key (e.g. `"artifact:chart"`,
 * `"artifact:mapbox"`, `"custom:mapbox"`, `"mermaid"`, `"report"`).
 * Fork extensions register new card renderers here without touching server code.
 */
export function registerVisualRenderer(
  key: string,
  renderer: OffscreenVisualRenderer,
): void {
  offscreenRenderers.set(key, renderer);
}

export function unregisterVisualRenderer(key: string): void {
  offscreenRenderers.delete(key);
}

export function resolveVisualRenderer(
  target: VisualCaptureTarget,
): OffscreenVisualRenderer | undefined {
  switch (target.kind) {
    case "artifact": {
      if (target.artifactKind) {
        const exact = offscreenRenderers.get(`artifact:${target.artifactKind}`);
        if (exact) return exact;
        const short = offscreenRenderers.get(target.artifactKind);
        if (short) return short;
      }
      return undefined;
    }
    case "custom": {
      return (
        offscreenRenderers.get(`custom:${target.renderer}`) ??
        offscreenRenderers.get(target.renderer)
      );
    }
    case "mermaid":
      return offscreenRenderers.get("mermaid");
    case "report":
      return offscreenRenderers.get("report");
  }
}
