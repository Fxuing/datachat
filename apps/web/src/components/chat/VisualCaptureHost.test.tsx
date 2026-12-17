import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import type { VisualCaptureRequestPayload } from "@datachat/shared";
import { VisualCaptureHost } from "./VisualCaptureHost";
import {
  registerLiveVisualTarget,
  registerVisualRenderer,
  unregisterVisualRenderer,
} from "../../lib/visual-capture";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const submitMock = vi.fn();
const getArtifactMock = vi.fn();
const captureDomMock = vi.fn();

vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return {
    ...actual,
    submitVisualCapture: (...args: unknown[]) => submitMock(...args),
    getArtifact: (...args: unknown[]) => getArtifactMock(...args),
  };
});

vi.mock("../../lib/visual-capture/dom-capture", async () => {
  const actual = await vi.importActual<typeof import("../../lib/visual-capture/dom-capture")>(
    "../../lib/visual-capture/dom-capture",
  );
  return {
    ...actual,
    captureDomElement: (...args: unknown[]) => captureDomMock(...args),
  };
});

describe("VisualCaptureHost", () => {
  beforeEach(() => {
    submitMock.mockReset().mockResolvedValue(undefined);
    getArtifactMock.mockReset();
    captureDomMock.mockReset().mockResolvedValue({
      mimeType: "image/png",
      dataBase64: TINY_PNG_B64,
      width: 720,
      height: 360,
    });
  });

  afterEach(() => {
    unregisterVisualRenderer("artifact:mapbox");
    unregisterVisualRenderer("custom:mapbox");
  });

  it("prefers mounted visible live targets and waits for readiness before capturing", async () => {
    const liveEl = document.createElement("div");
    liveEl.getBoundingClientRect = () =>
      ({ width: 640, height: 320, top: 0, left: 0, right: 640, bottom: 320 }) as DOMRect;
    document.body.appendChild(liveEl);

    const waitUntilReady = vi.fn(async () => undefined);
    const snapshotCanvases = vi.fn(async () => new Map<HTMLCanvasElement, string>());
    const unregisterLive = registerLiveVisualTarget("artifact:map-1", {
      getElement: () => liveEl,
      waitUntilReady,
      snapshotCanvases,
    });

    const onHandled = vi.fn();
    const request: VisualCaptureRequestPayload = {
      requestId: "req-live-1",
      toolCallId: "call-1",
      target: { kind: "artifact", artifactId: "map-1", artifactKind: "mapbox" },
      width: 640,
    };

    try {
      render(
        <VisualCaptureHost
          runId="run-1"
          requests={[request]}
          streamCharts={[]}
          onHandled={onHandled}
        />,
      );

      await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1));
      expect(waitUntilReady).toHaveBeenCalledTimes(1);
      expect(captureDomMock).toHaveBeenCalledWith(
        liveEl,
        expect.objectContaining({ width: 640, snapshotCanvases }),
      );
      expect(submitMock).toHaveBeenCalledWith("run-1", "req-live-1", {
        ok: true,
        mimeType: "image/png",
        dataBase64: TINY_PNG_B64,
        width: 720,
        height: 360,
        source: "live",
      });
      await waitFor(() => expect(onHandled).toHaveBeenCalledWith("req-live-1"));
    } finally {
      unregisterLive();
      liveEl.remove();
    }
  });

  it("falls back to offscreen registered fork renderer when live card is not yet mounted", async () => {
    registerVisualRenderer("artifact:mapbox", async (ctx) => {
      const mount = await ctx.mountReact(
        <div data-testid="offscreen-mapbox-card">Mapbox 杭州热力图</div>,
        { width: 800 },
      );
      try {
        const card = mount.container.firstElementChild as HTMLElement;
        expect(card.textContent).toContain("Mapbox 杭州热力图");
        return {
          mimeType: "image/png",
          dataBase64: TINY_PNG_B64,
          width: 800,
          height: 450,
        };
      } finally {
        mount.unmount();
      }
    });

    getArtifactMock.mockResolvedValue({
      id: "map-2",
      kind: "mapbox",
      columns: [],
      rowCount: 10,
      truncated: false,
      spec: { center: [120.15, 30.28] },
      createdAt: Date.now(),
    });

    const onHandled = vi.fn();
    const request: VisualCaptureRequestPayload = {
      requestId: "req-offscreen-1",
      toolCallId: "call-2",
      target: { kind: "artifact", artifactId: "map-2" },
    };

    const { getByTestId } = render(
      <VisualCaptureHost
        runId="run-1"
        requests={[request]}
        streamCharts={[]}
        onHandled={onHandled}
      />,
    );

    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1));
    expect(getArtifactMock).toHaveBeenCalledWith("map-2");
    expect(submitMock).toHaveBeenCalledWith("run-1", "req-offscreen-1", {
      ok: true,
      mimeType: "image/png",
      dataBase64: TINY_PNG_B64,
      width: 800,
      height: 450,
      source: "offscreen",
    });
    expect(getByTestId("visual-capture-stage").style.left).toBe("-99999px");
    await waitFor(() => expect(onHandled).toHaveBeenCalledWith("req-offscreen-1"));
  });

  it("reports RENDERER_NOT_FOUND cleanly when no renderer is registered for an unknown target", async () => {
    const onHandled = vi.fn();
    const request: VisualCaptureRequestPayload = {
      requestId: "req-missing-1",
      toolCallId: "call-3",
      target: { kind: "custom", renderer: "unregistered_widget" },
    };

    render(
      <VisualCaptureHost
        runId="run-1"
        requests={[request]}
        streamCharts={[]}
        onHandled={onHandled}
      />,
    );

    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1));
    expect(submitMock).toHaveBeenCalledWith(
      "run-1",
      "req-missing-1",
      expect.objectContaining({
        ok: false,
        code: "RENDERER_NOT_FOUND",
      }),
    );
    await waitFor(() => expect(onHandled).toHaveBeenCalledWith("req-missing-1"));
  });
});
