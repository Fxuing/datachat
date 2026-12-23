import { describe, expect, it, vi } from "vitest";
import type { RunEvent } from "@datachat/shared";
import { subscribeRunStream, type ActiveRunTransport } from "../src/index.js";

function makeStreamResponse(chunks: string[], contentType = "text/event-stream; charset=utf-8"): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": contentType },
  });
}

describe("subscribeRunStream", () => {
  it("parses multi-chunk fetch SSE with Bearer headers and completes on run_end", async () => {
    const fetchImpl = vi.fn(async () =>
      makeStreamResponse([
        "id: 1\nevent: run_start\ndata: {\"startedAt\":10}\n\n: ping\n\n",
        "id: 2\nevent: text_del",
        "ta\ndata: {\"text\":\"你好\"}\n\nid: 3\nevent: run_end\ndata: {\"status\":\"ok\"}\n\n",
      ]),
    );

    const events: Array<{ seq: number; event: RunEvent }> = [];
    const transports: ActiveRunTransport[] = [];
    let doneCount = 0;

    const unsubscribe = subscribeRunStream({
      runId: "r1",
      transport: "auto",
      resolveUrl: (path) => `https://api.example.com${path}`,
      getHeaders: () => ({ Authorization: "Bearer secret-jwt" }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onEvent: (seq, event) => events.push({ seq, event }),
      onTransportChange: (t) => transports.push(t),
      onDone: () => {
        doneCount += 1;
      },
    });

    await vi.waitFor(() => {
      expect(doneCount).toBe(1);
    });
    unsubscribe();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.com/api/runs/r1/stream");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-jwt");
    expect(transports).toEqual(["sse"]);
    expect(events).toEqual([
      { seq: 1, event: { type: "run_start", payload: { startedAt: 10 } } },
      { seq: 2, event: { type: "text_delta", payload: { text: "你好" } } },
      { seq: 3, event: { type: "run_end", payload: { status: "ok" } } },
    ]);
  });

  it("falls back automatically from non-stream SSE response to paginated polling", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/stream")) {
        return new Response("buffered", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }
      if (url.includes("after=0")) {
        return new Response(
          JSON.stringify({
            runId: "r2",
            status: "running",
            events: [{ seq: 1, event: { type: "text_delta", payload: { text: "A" } } }],
            lastSeq: 1,
            hasMore: true,
            done: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          runId: "r2",
          status: "ok",
          events: [
            { seq: 2, event: { type: "text_delta", payload: { text: "B" } } },
            { seq: 3, event: { type: "run_end", payload: { status: "ok" } } },
          ],
          lastSeq: 3,
          hasMore: false,
          done: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const events: Array<{ seq: number; event: RunEvent }> = [];
    const transports: ActiveRunTransport[] = [];
    let doneCount = 0;

    const unsubscribe = subscribeRunStream({
      runId: "r2",
      transport: "auto",
      pollIntervalMs: 5,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onEvent: (seq, event) => events.push({ seq, event }),
      onTransportChange: (t) => transports.push(t),
      onDone: () => {
        doneCount += 1;
      },
    });

    await vi.waitFor(() => {
      expect(doneCount).toBe(1);
    });
    unsubscribe();

    expect(transports).toEqual(["sse", "poll"]);
    expect(calls[0]).toBe("/api/runs/r2/stream");
    expect(calls[1]).toBe("/api/runs/r2/events?after=0&limit=200");
    expect(calls[2]).toBe("/api/runs/r2/events?after=1&limit=200");
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("supports direct poll mode without touching /stream", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          runId: "r3",
          status: "ok",
          events: [{ seq: 1, event: { type: "run_end", payload: { status: "ok" } } }],
          lastSeq: 1,
          hasMore: false,
          done: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const transports: ActiveRunTransport[] = [];
    let doneCount = 0;

    const unsubscribe = subscribeRunStream({
      runId: "r3",
      transport: "poll",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onEvent: () => undefined,
      onTransportChange: (t) => transports.push(t),
      onDone: () => {
        doneCount += 1;
      },
    });

    await vi.waitFor(() => {
      expect(doneCount).toBe(1);
    });
    unsubscribe();

    expect(transports).toEqual(["poll"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(
      "/api/runs/r3/events?after=0&limit=200",
    );
  });
});
