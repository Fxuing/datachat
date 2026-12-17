import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { VisualCaptureRequestPayload, VisualCaptureTarget } from "@datachat/shared";
import { ApiError, getArtifact, submitVisualCapture } from "../../lib/api";
import type { RunChartState } from "../../lib/run-events";
import {
  VisualCaptureClientError,
  captureDomElement,
  ensureBuiltinVisualRenderers,
  getLiveVisualTarget,
  resolveVisualRenderer,
  targetKeyFor,
  type OffscreenVisualMountOptions,
  type VisualCaptureSnapshot,
} from "../../lib/visual-capture";

export interface VisualCaptureHostProps {
  runId: string | null;
  requests: VisualCaptureRequestPayload[];
  streamCharts: RunChartState[];
  onHandled: (requestId: string) => void;
}

interface PortalEntry {
  key: number;
  node: ReactNode;
  container: HTMLElement;
  onCommit: () => void;
}

function PortalCommitBridge({
  onCommit,
  children,
}: {
  onCommit: () => void;
  children: ReactNode;
}) {
  useLayoutEffect(() => {
    onCommit();
  }, [onCommit]);
  return <>{children}</>;
}

function isLiveElementVisible(element: HTMLElement | null): element is HTMLElement {
  if (!element || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

async function resolveTargetForOffscreen(
  target: VisualCaptureTarget,
  streamCharts: RunChartState[],
): Promise<VisualCaptureTarget> {
  if (target.kind !== "artifact" || target.artifactKind) {
    return target;
  }
  if (streamCharts.some((chart) => chart.chartArtifactId === target.artifactId)) {
    return { ...target, artifactKind: "chart" };
  }
  const detail = await getArtifact(target.artifactId);
  return { ...target, artifactKind: detail.kind };
}

function toFailurePayload(error: unknown): { ok: false; code: string; message: string } {
  if (error instanceof VisualCaptureClientError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof ApiError) {
    return { ok: false, code: error.code, message: error.message };
  }
  return {
    ok: false,
    code: "CAPTURE_FAILED",
    message: error instanceof Error ? error.message : "页面视觉截图失败",
  };
}

/**
 * Hidden offscreen rendering stage for visual capture requests.
 * Prioritizes already-mounted live cards (via `useVisualCaptureTarget`), and falls
 * back to mounting registered components offscreen so ReAct tool loops can inspect
 * rendered charts/maps/diagrams before the streaming turn finishes.
 */
export function VisualCaptureHost({
  runId,
  requests,
  streamCharts,
  onHandled,
}: VisualCaptureHostProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [portal, setPortal] = useState<PortalEntry | null>(null);
  const [queueTick, setQueueTick] = useState(0);
  const portalSeqRef = useRef(0);
  const handledRef = useRef(new Set<string>());
  const processingRef = useRef(false);
  const mountedRef = useRef(true);
  const streamChartsRef = useRef(streamCharts);
  streamChartsRef.current = streamCharts;
  const onHandledRef = useRef(onHandled);
  onHandledRef.current = onHandled;
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    handledRef.current.clear();
    abortRef.current?.abort();
    abortRef.current = null;
    processingRef.current = false;
    setPortal(null);
  }, [runId]);

  useEffect(() => {
    if (!runId || processingRef.current) return;
    const nextRequest = requests.find((item) => !handledRef.current.has(item.requestId));
    if (!nextRequest) return;

    processingRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;

    const mountReact = (
      node: ReactNode,
      mountOptions?: OffscreenVisualMountOptions,
    ): Promise<{ container: HTMLElement; unmount: () => void }> => {
      const container = document.createElement("div");
      const width = mountOptions?.width ?? 720;
      container.style.width = `${width}px`;
      if (mountOptions?.height) {
        container.style.height = `${mountOptions.height}px`;
      }
      stageRef.current?.appendChild(container);
      const key = ++portalSeqRef.current;
      const handle = {
        container,
        unmount: () => {
          if (mountedRef.current) {
            setPortal((current) => (current?.key === key ? null : current));
          }
          container.remove();
        },
      };
      if (node === null || !mountedRef.current) {
        return Promise.resolve(handle);
      }
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve(handle);
        };
        const onAbort = () => {
          finish();
        };
        controller.signal.addEventListener("abort", onAbort, { once: true });
        setPortal({
          key,
          node,
          container,
          onCommit: () => {
            controller.signal.removeEventListener("abort", onAbort);
            finish();
          },
        });
      });
    };

    const runCapture = async () => {
      let source: "live" | "offscreen" = "offscreen";
      let snapshot: VisualCaptureSnapshot;

      const key = targetKeyFor(nextRequest.target);
      const liveTarget = getLiveVisualTarget(key);
      const liveElement = liveTarget?.getElement() ?? null;

      if (liveTarget && isLiveElementVisible(liveElement)) {
        source = "live";
        if (liveTarget.waitUntilReady) {
          await liveTarget.waitUntilReady(controller.signal);
        }
        if (controller.signal.aborted) {
          throw new VisualCaptureClientError("CAPTURE_ABORTED", "截图已中止");
        }
        if (liveTarget.capture) {
          snapshot = await liveTarget.capture({
            width: nextRequest.width,
            height: nextRequest.height,
            theme: nextRequest.theme,
            signal: controller.signal,
          });
        } else {
          snapshot = await captureDomElement(liveElement, {
            width: nextRequest.width,
            height: nextRequest.height,
            snapshotCanvases: liveTarget.snapshotCanvases,
          });
        }
      } else {
        source = "offscreen";
        ensureBuiltinVisualRenderers();
        const resolvedTarget = await resolveTargetForOffscreen(
          nextRequest.target,
          streamChartsRef.current,
        );
        if (controller.signal.aborted) {
          throw new VisualCaptureClientError("CAPTURE_ABORTED", "截图已中止");
        }
        const renderer = resolveVisualRenderer(resolvedTarget);
        if (!renderer) {
          throw new VisualCaptureClientError(
            "RENDERER_NOT_FOUND",
            `未注册支持该目标的离屏渲染器（${resolvedTarget.kind}）`,
          );
        }
        snapshot = await renderer({
          target: resolvedTarget,
          options: {
            width: nextRequest.width,
            height: nextRequest.height,
            theme: nextRequest.theme,
            signal: controller.signal,
          },
          streamCharts: streamChartsRef.current,
          mountReact,
          captureDom: captureDomElement,
        });
      }

      if (controller.signal.aborted) return;

      await submitVisualCapture(runId, nextRequest.requestId, {
        ok: true,
        mimeType: snapshot.mimeType,
        dataBase64: snapshot.dataBase64,
        ...(snapshot.width !== undefined ? { width: snapshot.width } : {}),
        ...(snapshot.height !== undefined ? { height: snapshot.height } : {}),
        source,
      }).catch((err: unknown) => {
        // Multi-tab race: another tab already submitted a valid capture for this requestId.
        if (err instanceof ApiError && err.status === 409) return;
        throw err;
      });
    };

    void runCapture()
      .catch(async (error: unknown) => {
        if (controller.signal.aborted) return;
        await submitVisualCapture(runId, nextRequest.requestId, toFailurePayload(error)).catch(
          () => undefined,
        );
      })
      .finally(() => {
        handledRef.current.add(nextRequest.requestId);
        if (abortRef.current === controller) {
          abortRef.current = null;
          processingRef.current = false;
        }
        if (mountedRef.current) {
          onHandledRef.current(nextRequest.requestId);
          setQueueTick((tick) => tick + 1);
        }
      });
  }, [runId, requests, queueTick]);

  return (
    <div
      ref={stageRef}
      data-testid="visual-capture-stage"
      aria-hidden="true"
      style={{
        position: "fixed",
        left: "-99999px",
        top: 0,
        pointerEvents: "none",
        zIndex: -1,
      }}
    >
      {portal
        ? createPortal(
            <PortalCommitBridge onCommit={portal.onCommit}>{portal.node}</PortalCommitBridge>,
            portal.container,
          )
        : null}
    </div>
  );
}
