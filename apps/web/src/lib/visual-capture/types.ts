import type { ReactNode } from "react";
import type { VisualCaptureTarget } from "@datachat/shared";
import type { RunChartState } from "../run-events";

export type VisualCaptureMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface VisualCaptureSnapshot {
  mimeType: VisualCaptureMimeType;
  dataBase64: string;
  width?: number;
  height?: number;
}

export interface VisualCaptureOptions {
  width?: number;
  height?: number;
  theme?: "light" | "dark" | "auto";
  signal?: AbortSignal;
}

export class VisualCaptureClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "VisualCaptureClientError";
  }
}

export interface DomCaptureOptions {
  width?: number;
  height?: number;
  backgroundColor?: string;
  /**
   * Optional hook to capture `<canvas>` elements (e.g. WebGL canvases like Mapbox GL / Three.js
   * where `preserveDrawingBuffer` is false) before DOM cloning.
   */
  snapshotCanvases?: (root: HTMLElement) => Promise<Map<HTMLCanvasElement, string>>;
}

export interface LiveVisualTargetHandle {
  /** Return the mounted DOM container for this visualization. */
  getElement: () => HTMLElement | null;
  /** Optional readiness hook (e.g. wait for Mapbox `idle` or async tiles). */
  waitUntilReady?: (signal: AbortSignal) => Promise<void>;
  /** Optional canvas pre-snapshot hook (e.g. WebGL `map.getCanvas().toDataURL()`). */
  snapshotCanvases?: (root: HTMLElement) => Promise<Map<HTMLCanvasElement, string>>;
  /** Optional full override; when omitted, generic DOM capture is used. */
  capture?: (options: VisualCaptureOptions) => Promise<VisualCaptureSnapshot>;
}

export interface OffscreenVisualMountOptions {
  width?: number;
  height?: number;
  theme?: "light" | "dark" | "auto";
}

export interface OffscreenVisualRendererContext {
  target: VisualCaptureTarget;
  options: VisualCaptureOptions;
  streamCharts: RunChartState[];
  mountReact: (
    node: ReactNode,
    mountOptions?: OffscreenVisualMountOptions,
  ) => Promise<{ container: HTMLElement; unmount: () => void }>;
  captureDom: (
    element: HTMLElement,
    captureOptions?: DomCaptureOptions,
  ) => Promise<VisualCaptureSnapshot>;
}

export type OffscreenVisualRenderer = (
  ctx: OffscreenVisualRendererContext,
) => Promise<VisualCaptureSnapshot>;
