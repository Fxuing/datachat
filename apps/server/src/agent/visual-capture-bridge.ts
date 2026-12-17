import { randomUUID } from "node:crypto";
import type { VisualCaptureRequestPayload, VisualCaptureTarget } from "@datachat/shared";

export const VISUAL_CAPTURE_DEFAULT_TIMEOUT_MS = 12_000;
export const VISUAL_CAPTURE_MAX_TIMEOUT_MS = 20_000;
export const VISUAL_CAPTURE_NO_CLIENT_GRACE_MS = 1_500;
export const VISUAL_CAPTURE_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const VISUAL_CAPTURE_ALLOWED_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type VisualCaptureMimeType = (typeof VISUAL_CAPTURE_ALLOWED_MIME_TYPES)[number];

export type VisualCaptureSubmission =
  | {
      ok: true;
      imageBuffer: Buffer;
      mimeType: VisualCaptureMimeType;
      width?: number;
      height?: number;
      source?: "live" | "offscreen";
    }
  | {
      ok: false;
      code?: string;
      message?: string;
    };

export type VisualCaptureOutcome =
  | {
      ok: true;
      requestId: string;
      imageBuffer: Buffer;
      mimeType: VisualCaptureMimeType;
      width?: number;
      height?: number;
      source?: "live" | "offscreen";
    }
  | {
      ok: false;
      requestId: string;
      code: string;
      message: string;
    };

export interface VisualCaptureSubmitVerdict {
  accepted: boolean;
  code?: string;
  message?: string;
}

export interface VisualCaptureRequestInput {
  runId: string;
  toolCallId: string;
  target: VisualCaptureTarget;
  width?: number;
  height?: number;
  theme?: "light" | "dark" | "auto";
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface VisualCaptureBridgeOptions {
  onRequest: (runId: string, payload: VisualCaptureRequestPayload) => void;
  hasWebClient: () => boolean;
  defaultTimeoutMs?: number;
  noClientGraceMs?: number;
}

interface PendingCaptureEntry {
  runId: string;
  payload: VisualCaptureRequestPayload;
  fullTimeoutMs: number;
  onGraceTimer: boolean;
  timer?: NodeJS.Timeout;
  cleanupAbort?: () => void;
  resolve: (outcome: VisualCaptureOutcome) => void;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Verify image Magic Bytes so spoofed or corrupt uploads cannot pass as images. */
export function detectImageMimeType(buffer: Buffer): VisualCaptureMimeType | null {
  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * Suspends server-side `capture_visual` tool calls until an active Web client
 * captures the requested target (live DOM or offscreen stage) and POSTs the image back.
 */
export class VisualCaptureBridge {
  private readonly pending = new Map<string, PendingCaptureEntry>();
  private readonly defaultTimeoutMs: number;
  private readonly noClientGraceMs: number;

  constructor(private readonly options: VisualCaptureBridgeOptions) {
    this.defaultTimeoutMs = Math.min(
      Math.max(500, options.defaultTimeoutMs ?? VISUAL_CAPTURE_DEFAULT_TIMEOUT_MS),
      VISUAL_CAPTURE_MAX_TIMEOUT_MS,
    );
    this.noClientGraceMs = Math.max(50, options.noClientGraceMs ?? VISUAL_CAPTURE_NO_CLIENT_GRACE_MS);
  }

  requestCapture(input: VisualCaptureRequestInput): Promise<VisualCaptureOutcome> {
    const requestId = randomUUID();
    if (input.signal?.aborted) {
      return Promise.resolve({
        ok: false,
        requestId,
        code: "CAPTURE_ABORTED",
        message: "截图请求已中止",
      });
    }

    const payload: VisualCaptureRequestPayload = {
      requestId,
      toolCallId: input.toolCallId,
      target: input.target,
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
      ...(input.theme !== undefined ? { theme: input.theme } : {}),
    };

    const fullTimeoutMs = Math.min(
      Math.max(500, input.timeoutMs ?? this.defaultTimeoutMs),
      VISUAL_CAPTURE_MAX_TIMEOUT_MS,
    );

    return new Promise<VisualCaptureOutcome>((resolve) => {
      const entry: PendingCaptureEntry = {
        runId: input.runId,
        payload,
        fullTimeoutMs,
        onGraceTimer: !this.options.hasWebClient(),
        resolve,
      };

      if (input.signal) {
        const onAbort = () => {
          this.settle(requestId, {
            ok: false,
            requestId,
            code: "CAPTURE_ABORTED",
            message: "截图请求已中止",
          });
        };
        input.signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanupAbort = () => input.signal?.removeEventListener("abort", onAbort);
      }

      this.pending.set(requestId, entry);
      this.armTimer(requestId, entry);

      try {
        this.options.onRequest(input.runId, payload);
      } catch (error) {
        this.settle(requestId, {
          ok: false,
          requestId,
          code: "CAPTURE_DISPATCH_FAILED",
          message: error instanceof Error ? error.message : "下发截图请求失败",
        });
      }
    });
  }

  /** Promote any pending requests waiting on the no-client grace timer when an SSE client connects. */
  onWebClientAttached(): void {
    for (const [requestId, entry] of this.pending) {
      if (!entry.onGraceTimer) continue;
      entry.onGraceTimer = false;
      this.armTimer(requestId, entry);
    }
  }

  listPending(runId: string): VisualCaptureRequestPayload[] {
    const result: VisualCaptureRequestPayload[] = [];
    for (const entry of this.pending.values()) {
      if (entry.runId === runId) {
        result.push(entry.payload);
      }
    }
    return result;
  }

  submitResult(
    runId: string,
    requestId: string,
    submission: VisualCaptureSubmission,
  ): VisualCaptureSubmitVerdict {
    const entry = this.pending.get(requestId);
    if (!entry || entry.runId !== runId) {
      return {
        accepted: false,
        code: "NOT_FOUND",
        message: "截图请求不存在或已完成",
      };
    }

    if (submission.ok) {
      if (
        submission.imageBuffer.length === 0 ||
        submission.imageBuffer.length > VISUAL_CAPTURE_MAX_IMAGE_BYTES
      ) {
        return {
          accepted: false,
          code: "INVALID_IMAGE",
          message: "截图大小为空或超出 2 MB 上限",
        };
      }
      const detected = detectImageMimeType(submission.imageBuffer);
      if (!detected || detected !== submission.mimeType) {
        return {
          accepted: false,
          code: "INVALID_IMAGE",
          message: "截图图片格式校验失败",
        };
      }

      this.settle(requestId, {
        ok: true,
        requestId,
        imageBuffer: submission.imageBuffer,
        mimeType: submission.mimeType,
        ...(submission.width !== undefined ? { width: submission.width } : {}),
        ...(submission.height !== undefined ? { height: submission.height } : {}),
        ...(submission.source !== undefined ? { source: submission.source } : {}),
      });
      return { accepted: true };
    }

    this.settle(requestId, {
      ok: false,
      requestId,
      code: submission.code?.trim() || "CAPTURE_FAILED",
      message: submission.message?.trim() || "浏览器截图失败",
    });
    return { accepted: true };
  }

  clear(runId?: string): void {
    for (const [requestId, entry] of [...this.pending]) {
      if (runId !== undefined && entry.runId !== runId) continue;
      this.settle(requestId, {
        ok: false,
        requestId,
        code: "CAPTURE_ABORTED",
        message: "运行已结束，截图请求已取消",
      });
    }
  }

  dispose(): void {
    this.clear();
  }

  private armTimer(requestId: string, entry: PendingCaptureEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.onGraceTimer) {
      entry.timer = setTimeout(() => {
        this.settle(requestId, {
          ok: false,
          requestId,
          code: "NO_ACTIVE_VIEWPORT",
          message: "当前没有在线的浏览器页面可以执行截图渲染",
        });
      }, this.noClientGraceMs);
    } else {
      entry.timer = setTimeout(() => {
        this.settle(requestId, {
          ok: false,
          requestId,
          code: "CAPTURE_TIMEOUT",
          message: "等待浏览器截图超时",
        });
      }, entry.fullTimeoutMs);
    }
    entry.timer.unref?.();
  }

  private settle(requestId: string, outcome: VisualCaptureOutcome): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    if (entry.timer) clearTimeout(entry.timer);
    entry.cleanupAbort?.();
    entry.resolve(outcome);
  }
}
