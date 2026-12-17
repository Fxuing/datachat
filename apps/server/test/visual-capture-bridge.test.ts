import { describe, expect, it, vi } from "vitest";
import {
  VISUAL_CAPTURE_MAX_IMAGE_BYTES,
  VisualCaptureBridge,
  detectImageMimeType,
} from "../src/agent/visual-capture-bridge.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);
const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const TINY_WEBP = Buffer.from("52494646120000005745425056503820", "hex");

describe("detectImageMimeType", () => {
  it("identifies PNG, JPEG, and WebP magic bytes and rejects invalid headers", () => {
    expect(detectImageMimeType(TINY_PNG)).toBe("image/png");
    expect(detectImageMimeType(TINY_JPEG)).toBe("image/jpeg");
    expect(detectImageMimeType(TINY_WEBP)).toBe("image/webp");
    expect(detectImageMimeType(Buffer.from("<html>not-an-image</html>"))).toBeNull();
  });
});

describe("VisualCaptureBridge", () => {
  it("suspends request until browser submits valid image and enforces single winner", async () => {
    const onRequest = vi.fn();
    const bridge = new VisualCaptureBridge({
      onRequest,
      hasWebClient: () => true,
      defaultTimeoutMs: 5_000,
    });

    const promise = bridge.requestCapture({
      runId: "run-1",
      toolCallId: "tool-1",
      target: { kind: "artifact", artifactId: "art-1", artifactKind: "chart" },
      width: 720,
    });

    expect(onRequest).toHaveBeenCalledTimes(1);
    const payload = onRequest.mock.calls[0]![1];
    expect(bridge.listPending("run-1")).toHaveLength(1);

    const badVerdict = bridge.submitResult("run-1", payload.requestId, {
      ok: true,
      imageBuffer: Buffer.from("not-a-png"),
      mimeType: "image/png",
    });
    expect(badVerdict).toMatchObject({ accepted: false, code: "INVALID_IMAGE" });
    expect(bridge.listPending("run-1")).toHaveLength(1);

    const first = bridge.submitResult("run-1", payload.requestId, {
      ok: true,
      imageBuffer: TINY_PNG,
      mimeType: "image/png",
      width: 720,
      height: 360,
      source: "offscreen",
    });
    expect(first).toEqual({ accepted: true });

    const duplicate = bridge.submitResult("run-1", payload.requestId, {
      ok: true,
      imageBuffer: TINY_PNG,
      mimeType: "image/png",
    });
    expect(duplicate).toMatchObject({ accepted: false, code: "NOT_FOUND" });

    const outcome = await promise;
    expect(outcome).toMatchObject({
      ok: true,
      requestId: payload.requestId,
      mimeType: "image/png",
      width: 720,
      height: 360,
      source: "offscreen",
    });
    expect(bridge.listPending("run-1")).toHaveLength(0);
    bridge.dispose();
  });

  it("rejects images larger than the 2 MB cap without dropping the pending capture", async () => {
    const onRequest = vi.fn();
    const bridge = new VisualCaptureBridge({
      onRequest,
      hasWebClient: () => true,
    });
    const promise = bridge.requestCapture({
      runId: "run-1",
      toolCallId: "tool-1",
      target: { kind: "mermaid", source: "graph TD; A-->B;" },
    });
    const requestId = onRequest.mock.calls[0]![1].requestId;
    const oversized = Buffer.concat([TINY_PNG, Buffer.alloc(VISUAL_CAPTURE_MAX_IMAGE_BYTES + 1)]);

    const verdict = bridge.submitResult("run-1", requestId, {
      ok: true,
      imageBuffer: oversized,
      mimeType: "image/png",
    });
    expect(verdict).toMatchObject({ accepted: false, code: "INVALID_IMAGE" });
    expect(bridge.listPending("run-1")).toHaveLength(1);

    bridge.clear("run-1");
    await expect(promise).resolves.toMatchObject({ ok: false, code: "CAPTURE_ABORTED" });
  });

  it("fast-fails with NO_ACTIVE_VIEWPORT when no web client attaches within grace period", async () => {
    const bridge = new VisualCaptureBridge({
      onRequest: vi.fn(),
      hasWebClient: () => false,
      noClientGraceMs: 60,
    });

    const outcome = await bridge.requestCapture({
      runId: "run-1",
      toolCallId: "tool-1",
      target: { kind: "custom", renderer: "mapbox", payload: { center: [121.4, 31.2] } },
    });

    expect(outcome).toMatchObject({ ok: false, code: "NO_ACTIVE_VIEWPORT" });
  });

  it("promotes grace timer when a web client attaches mid-request", async () => {
    const onRequest = vi.fn();
    let clientOnline = false;
    const bridge = new VisualCaptureBridge({
      onRequest,
      hasWebClient: () => clientOnline,
      noClientGraceMs: 80,
      defaultTimeoutMs: 2_000,
    });

    const promise = bridge.requestCapture({
      runId: "run-1",
      toolCallId: "tool-1",
      target: { kind: "report", reportId: "rep-1" },
    });
    const requestId = onRequest.mock.calls[0]![1].requestId;

    clientOnline = true;
    bridge.onWebClientAttached();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(bridge.listPending("run-1")).toHaveLength(1);
    bridge.submitResult("run-1", requestId, {
      ok: true,
      imageBuffer: TINY_PNG,
      mimeType: "image/png",
    });
    await expect(promise).resolves.toMatchObject({ ok: true, requestId });
  });

  it("settles with CAPTURE_TIMEOUT when browser never responds", async () => {
    const bridge = new VisualCaptureBridge({
      onRequest: vi.fn(),
      hasWebClient: () => true,
      defaultTimeoutMs: 500,
    });
    const outcome = await bridge.requestCapture({
      runId: "run-1",
      toolCallId: "tool-1",
      target: { kind: "mermaid", source: "graph TD; A-->B;" },
      timeoutMs: 500,
    });
    expect(outcome).toMatchObject({ ok: false, code: "CAPTURE_TIMEOUT" });
  });

  it("handles abort signal cleanly", async () => {
    const controller = new AbortController();
    const bridge = new VisualCaptureBridge({
      onRequest: vi.fn(),
      hasWebClient: () => true,
      defaultTimeoutMs: 5_000,
    });
    const promise = bridge.requestCapture({
      runId: "run-1",
      toolCallId: "tool-1",
      target: { kind: "mermaid", source: "graph TD; A-->B;" },
      signal: controller.signal,
    });
    controller.abort();
    await expect(promise).resolves.toMatchObject({ ok: false, code: "CAPTURE_ABORTED" });
    expect(bridge.listPending("run-1")).toHaveLength(0);
  });
});
