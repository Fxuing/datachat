import type { RunEvent, RunEventsPollResponse } from "@datachat/shared";
import type { RunConnection } from "./run-events.js";

export type RunStreamTransport = "auto" | "sse" | "poll";
export type ActiveRunTransport = "sse" | "poll";

export interface SubscribeRunStreamOptions {
  runId: string;
  initialAfter?: number;
  transport?: RunStreamTransport;
  resolveUrl?: (path: string) => string;
  getHeaders?: () => Record<string, string>;
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  sseMaxFailures?: number;
  pollMaxFailures?: number;
  onEvent: (seq: number, event: RunEvent) => void;
  onConnection?: (connection: RunConnection) => void;
  onTransportChange?: (transport: ActiveRunTransport) => void;
  onFailure?: (message: string) => void;
  onDone?: () => void;
}

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_SSE_MAX_FAILURES = 2;
const DEFAULT_POLL_MAX_FAILURES = 5;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 8_000;
const POLL_PAGE_LIMIT = 200;

function isFatalHttpStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404;
}

function parseSseBlock(
  block: string,
): { id: number; type: string; payload: unknown } | null {
  let eventType = "";
  let rawId = "";
  const dataLines: string[] = [];

  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    const colonIndex = rawLine.indexOf(":");
    const field = colonIndex === -1 ? rawLine : rawLine.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : rawLine.slice(colonIndex + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") eventType = value.trim();
    else if (field === "data") dataLines.push(value);
    else if (field === "id") rawId = value.trim();
  }

  if (!eventType || dataLines.length === 0) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(dataLines.join("\n"));
  } catch {
    return null;
  }
  const parsedId = Number.parseInt(rawId, 10);
  return {
    id: Number.isFinite(parsedId) && parsedId > 0 ? parsedId : 0,
    type: eventType,
    payload,
  };
}

/**
 * Dual-transport subscription for a run's event log:
 * - Primary: `fetch`-based SSE (`GET /api/runs/:id/stream`) so Bearer headers work.
 * - Fallback: incremental JSON polling (`GET /api/runs/:id/events?after=&limit=`)
 *   when gateways buffer/drop SSE streams or on WebViews without streaming bodies.
 */
export function subscribeRunStream(options: SubscribeRunStreamOptions): () => void {
  const {
    runId,
    initialAfter = 0,
    transport = "auto",
    resolveUrl = (path) => path,
    getHeaders,
    credentials,
    fetchImpl = fetch,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    sseMaxFailures = DEFAULT_SSE_MAX_FAILURES,
    pollMaxFailures = DEFAULT_POLL_MAX_FAILURES,
    onEvent,
    onConnection,
    onTransportChange,
    onFailure,
    onDone,
  } = options;

  let disposed = false;
  let finished = false;
  let lastSeq = initialAfter;
  let sseFailures = 0;
  let pollFailures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const finishDone = () => {
    if (disposed || finished) return;
    finished = true;
    clearTimer();
    activeController?.abort();
    activeController = null;
    onConnection?.("closed");
    onDone?.();
  };

  const fail = (message: string) => {
    if (disposed || finished) return;
    finished = true;
    clearTimer();
    activeController?.abort();
    activeController = null;
    onConnection?.("closed");
    onFailure?.(message);
  };

  const schedule = (fn: () => void, delayMs: number) => {
    if (disposed || finished) return;
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      if (!disposed && !finished) fn();
    }, delayMs);
  };

  const emitEvent = (seq: number, event: RunEvent) => {
    const isEphemeral = event.type === "visual_capture_request";
    if (!isEphemeral && seq > 0) {
      if (seq <= lastSeq) return;
      lastSeq = seq;
    }
    onEvent(isEphemeral ? 0 : seq, event);
    if (event.type === "run_end") {
      finishDone();
    }
  };

  const runPollOnce = async () => {
    if (disposed || finished) return;
    const controller = new AbortController();
    activeController = controller;
    onConnection?.(pollFailures > 0 ? "reconnecting" : "open");

    try {
      const url = resolveUrl(
        `/api/runs/${encodeURIComponent(runId)}/events?after=${lastSeq}&limit=${POLL_PAGE_LIMIT}`,
      );
      const response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          ...(getHeaders?.() ?? {}),
        },
        ...(credentials ? { credentials } : {}),
        signal: controller.signal,
      });

      if (disposed || finished) return;
      if (!response.ok) {
        if (isFatalHttpStatus(response.status)) {
          fail(response.status === 401 ? "登录已失效，请重新登录" : "无法获取运行状态");
          return;
        }
        throw new Error(`HTTP ${response.status}`);
      }

      const data = (await response.json()) as RunEventsPollResponse;
      if (disposed || finished) return;
      pollFailures = 0;
      onConnection?.("open");

      for (const item of data.events ?? []) {
        emitEvent(item.seq, item.event);
        if (finished || disposed) return;
      }
      if (typeof data.lastSeq === "number" && data.lastSeq > lastSeq) {
        lastSeq = data.lastSeq;
      }
      if (data.done) {
        finishDone();
        return;
      }
      schedule(runPollOnce, data.hasMore ? 0 : pollIntervalMs);
    } catch (err) {
      if (disposed || finished || (err instanceof Error && err.name === "AbortError")) return;
      pollFailures += 1;
      if (pollFailures >= pollMaxFailures) {
        fail("连接中断，请稍后重试");
        return;
      }
      onConnection?.("reconnecting");
      const delay = Math.min(BACKOFF_BASE_MS * 2 ** (pollFailures - 1), BACKOFF_MAX_MS);
      schedule(runPollOnce, delay);
    } finally {
      if (activeController === controller) activeController = null;
    }
  };

  const startPolling = () => {
    if (disposed || finished) return;
    onTransportChange?.("poll");
    onConnection?.("connecting");
    void runPollOnce();
  };

  const runSse = async () => {
    if (disposed || finished) return;
    const controller = new AbortController();
    activeController = controller;
    onTransportChange?.("sse");
    onConnection?.(lastSeq > 0 || sseFailures > 0 ? "reconnecting" : "connecting");

    try {
      const suffix = lastSeq > 0 ? `?after=${lastSeq}` : "";
      const url = resolveUrl(`/api/runs/${encodeURIComponent(runId)}/stream${suffix}`);
      const response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          ...(getHeaders?.() ?? {}),
        },
        ...(credentials ? { credentials } : {}),
        signal: controller.signal,
      });

      if (disposed || finished) return;
      if (!response.ok) {
        if (isFatalHttpStatus(response.status)) {
          fail(response.status === 401 ? "登录已失效，请重新登录" : "无法连接运行流");
          return;
        }
        throw new Error(`HTTP ${response.status}`);
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!response.body || (contentType && !contentType.includes("text/event-stream"))) {
        if (transport === "auto") {
          startPolling();
          return;
        }
        throw new Error("当前环境不支持 SSE 流式响应");
      }

      onConnection?.("open");
      sseFailures = 0;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!disposed && !finished) {
        const { value, done } = await reader.read();
        if (disposed || finished) break;
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.search(/\r?\n\r?\n/);
        while (boundary !== -1) {
          const match = /\r?\n\r?\n/.exec(buffer.slice(boundary));
          const sepLen = match ? match[0].length : 2;
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + sepLen);
          const parsed = parseSseBlock(block);
          if (parsed) {
            emitEvent(parsed.id, { type: parsed.type, payload: parsed.payload } as RunEvent);
            if (finished || disposed) break;
          }
          boundary = buffer.search(/\r?\n\r?\n/);
        }
      }

      if (!finished && !disposed) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          const parsed = parseSseBlock(buffer);
          if (parsed) {
            emitEvent(parsed.id, { type: parsed.type, payload: parsed.payload } as RunEvent);
          }
        }
      }

      if (!finished && !disposed) {
        throw new Error("SSE stream closed before run_end");
      }
    } catch (err) {
      if (disposed || finished || (err instanceof Error && err.name === "AbortError")) return;
      sseFailures += 1;
      if (transport === "auto" && sseFailures >= sseMaxFailures) {
        startPolling();
        return;
      }
      if (transport === "sse" && sseFailures >= Math.max(5, sseMaxFailures)) {
        fail("连接中断，请刷新页面重试");
        return;
      }
      onConnection?.("reconnecting");
      const delay = Math.min(BACKOFF_BASE_MS * 2 ** (sseFailures - 1), BACKOFF_MAX_MS);
      schedule(() => void runSse(), delay);
    } finally {
      if (activeController === controller) activeController = null;
    }
  };

  if (transport === "poll") {
    startPolling();
  } else {
    void runSse();
  }

  return () => {
    disposed = true;
    clearTimer();
    activeController?.abort();
    activeController = null;
  };
}
