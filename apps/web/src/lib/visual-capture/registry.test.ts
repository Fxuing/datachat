import { createElement, useRef } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureDomElement, parseDataUrlBase64 } from "./dom-capture";
import {
  getLiveVisualTarget,
  registerVisualRenderer,
  resolveVisualRenderer,
  targetKeyFor,
  unregisterVisualRenderer,
  useVisualCaptureTarget,
} from "./registry";

const TINY_PNG_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const domToPngMock = vi.fn();
vi.mock("modern-screenshot", () => ({
  domToPng: (...args: unknown[]) => domToPngMock(...args),
}));

afterEach(() => {
  domToPngMock.mockReset();
  unregisterVisualRenderer("artifact:mapbox");
  unregisterVisualRenderer("custom:mapbox");
  unregisterVisualRenderer("legacy");
  vi.restoreAllMocks();
});

describe("visual-capture registry", () => {
  it("computes stable target keys and resolves fork renderers by prefix and short name", () => {
    expect(targetKeyFor({ kind: "artifact", artifactId: "a1" })).toBe("artifact:a1");
    expect(targetKeyFor({ kind: "report", reportId: "r1" })).toBe("report:r1");
    expect(targetKeyFor({ kind: "mermaid", source: " graph TD; A-->B; " })).toBe(
      "mermaid:graph TD; A-->B;",
    );
    expect(targetKeyFor({ kind: "custom", renderer: "mapbox" })).toBe("custom:mapbox");

    const mapArtifactRenderer = vi.fn();
    const mapCustomRenderer = vi.fn();
    const legacyRenderer = vi.fn();
    registerVisualRenderer("artifact:mapbox", mapArtifactRenderer);
    registerVisualRenderer("custom:mapbox", mapCustomRenderer);
    registerVisualRenderer("legacy", legacyRenderer);

    expect(
      resolveVisualRenderer({ kind: "artifact", artifactId: "a1", artifactKind: "mapbox" }),
    ).toBe(mapArtifactRenderer);
    expect(
      resolveVisualRenderer({ kind: "artifact", artifactId: "a2", artifactKind: "legacy" }),
    ).toBe(legacyRenderer);
    expect(resolveVisualRenderer({ kind: "custom", renderer: "mapbox" })).toBe(mapCustomRenderer);
    expect(resolveVisualRenderer({ kind: "custom", renderer: "unknown" })).toBeUndefined();
  });

  it("registers and unregisters live targets via useVisualCaptureTarget", () => {
    function SampleCard({ captureKey }: { captureKey: string | null }) {
      const ref = useRef<HTMLDivElement | null>(null);
      useVisualCaptureTarget(captureKey, { getElement: () => ref.current });
      return createElement("div", { ref, "data-testid": "card" }, "map");
    }

    const { rerender, unmount } = render(createElement(SampleCard, { captureKey: "artifact:m1" }));
    expect(getLiveVisualTarget("artifact:m1")?.getElement()).not.toBeNull();

    rerender(createElement(SampleCard, { captureKey: null }));
    expect(getLiveVisualTarget("artifact:m1")).toBeUndefined();

    rerender(createElement(SampleCard, { captureKey: "artifact:m2" }));
    expect(getLiveVisualTarget("artifact:m2")?.getElement()).not.toBeNull();

    unmount();
    expect(getLiveVisualTarget("artifact:m2")).toBeUndefined();
  });

  it("substitutes tagged WebGL canvases on cloned DOM nodes and cleans attributes afterwards", async () => {
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(() => ({}) as CanvasRenderingContext2D);

    const root = document.createElement("div");
    const title = document.createElement("div");
    title.textContent = "门店热力图";
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 240;
    root.append(title, canvas);
    document.body.appendChild(root);

    domToPngMock.mockImplementation(
      async (node: HTMLElement, options: { onCloneNode?: (cloned: Node) => void }) => {
        const cloned = node.cloneNode(true) as HTMLElement;
        options.onCloneNode?.(cloned);
        expect(cloned.querySelector("canvas")).toBeNull();
        const img = cloned.querySelector("img");
        expect(img).not.toBeNull();
        expect(img?.getAttribute("src")).toBe(TINY_PNG_URL);
        return TINY_PNG_URL;
      },
    );

    try {
      const snapshot = await captureDomElement(root, {
        width: 640,
        height: 360,
        snapshotCanvases: async () => new Map([[canvas, TINY_PNG_URL]]),
      });
      expect(snapshot.mimeType).toBe("image/png");
      expect(snapshot.dataBase64).toBe(parseDataUrlBase64(TINY_PNG_URL)?.dataBase64);
      expect(canvas.hasAttribute("data-dc-capture-canvas-id")).toBe(false);
      expect(getContextSpy).toHaveBeenCalled();
    } finally {
      root.remove();
    }
  });
});
