import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/ui/toast";
import { setServerBaseUrl, setStreamTransport } from "../lib/platform";
import ChatPage from "./ChatPage";

function renderChat(initialPath = "/chat") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/chat/:conversationId" element={<ChatPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("ChatPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setServerBaseUrl("");
    setStreamTransport("poll");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads datasource, sends prompt via polling fallback, renders result card, and opens fullscreen table", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/datasources")) {
        return new Response(
          JSON.stringify({
            datasources: [{ id: "ds1", name: "测试库", type: "mysql", status: "ok" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/conversations") && !init?.method && !url.includes("/c1")) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
      }
      if (url.includes("/api/asr/config")) {
        return new Response(JSON.stringify({ enabled: false }), { status: 200 });
      }
      if (url.includes("/api/notifications")) {
        return new Response(JSON.stringify({ notifications: [], unread: 0 }), { status: 200 });
      }
      if (url === "/api/conversations" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            conversation: {
              id: "c1",
              datasourceId: "ds1",
              title: "统计结果",
              modelId: null,
              thinkingLevel: "off",
              status: "active",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              lastMessageAt: Date.now(),
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/conversations/c1/messages" && init?.method === "POST") {
        return new Response(JSON.stringify({ runId: "r1", position: 1 }), { status: 202 });
      }
      if (url.includes("/api/runs/r1/events")) {
        return new Response(
          JSON.stringify({
            runId: "r1",
            status: "ok",
            events: [
              {
                seq: 1,
                event: {
                  type: "result",
                  payload: {
                    artifactId: "a1",
                    columns: [
                      { name: "city", type: "string" },
                      { name: "cnt", type: "number" },
                    ],
                    rows: [
                      ["北京", 12],
                      ["上海", 9],
                    ],
                    rowCount: 2,
                    truncated: false,
                    sql: "SELECT city, cnt FROM stats",
                  },
                },
              },
              {
                seq: 2,
                event: {
                  type: "text_delta",
                  payload: { text: "统计如下：\n[[result:a1|城市统计]]" },
                },
              },
              { seq: 3, event: { type: "run_end", payload: { status: "ok" } } },
            ],
            lastSeq: 3,
            hasMore: false,
            done: true,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/conversations/c1")) {
        return new Response(
          JSON.stringify({
            conversation: {
              id: "c1",
              datasourceId: "ds1",
              title: "统计结果",
              modelId: null,
              thinkingLevel: "off",
              status: "active",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              lastMessageAt: Date.now(),
            },
            messages: [
              {
                runId: "r1",
                status: "ok",
                user: { content: "看看各城市数量" },
                assistant: { content: "统计如下：\n[[result:a1|城市统计]]" },
                tools: [],
                results: [
                  {
                    artifactId: "a1",
                    columns: [
                      { name: "city", type: "string" },
                      { name: "cnt", type: "number" },
                    ],
                    rows: [
                      ["北京", 12],
                      ["上海", 9],
                    ],
                    rowCount: 2,
                    truncated: false,
                    sql: "SELECT city, cnt FROM stats",
                  },
                ],
                sqls: [],
                error: null,
                createdAt: Date.now(),
              },
            ],
            artifacts: [],
            activeRun: null,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/artifacts/a1/rows")) {
        return new Response(
          JSON.stringify({
            columns: [
              { name: "city", type: "string" },
              { name: "cnt", type: "number" },
            ],
            rows: [
              ["北京", 12],
              ["上海", 9],
            ],
            total: 2,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/runs/r1/suggestions")) {
        return new Response(JSON.stringify({ suggestions: ["按周查看趋势"] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderChat();

    expect(await screen.findByText("测试库")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("输入你想查询的问题…"), "看看各城市数量");
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(await screen.findByText("城市统计")).toBeInTheDocument();
    expect(screen.getByText("北京")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "全屏看表" }));
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "城市统计" })).toBeInTheDocument();
    });
    expect(screen.getByText("已加载 2 / 2 行")).toBeInTheDocument();
  });
});
