import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import type { Conversation, ConversationDetail, DatasourceSummary, SessionUser } from "./lib/api";

const user: SessionUser = {
  id: "u-1",
  username: "alice",
  displayName: "Alice",
  role: "user",
  status: "active",
};

const datasource: DatasourceSummary = {
  id: "ds-1",
  name: "demo",
  type: "mysql",
  host: "127.0.0.1",
  port: 3306,
  database: "demo",
  username: "demo",
  sslMode: "disable",
  status: "ok",
  readOnlyVerified: true,
  allowWriteAccount: false,
  lastCheckedAt: null,
};

const model = {
  id: "siliconflow::Qwen/Qwen3",
  modelId: "Qwen/Qwen3",
  providerId: "siliconflow",
  providerName: "SiliconFlow",
  name: "Qwen3",
  contextWindow: 128_000,
  maxTokens: 8_192,
};

const conversation: Conversation = {
  id: "c-1",
  datasourceId: datasource.id,
  title: "第一会话",
  modelId: null,
  thinkingLevel: "medium",
  status: "active",
  createdAt: 1,
  updatedAt: 1,
  lastMessageAt: null,
};

const detail: ConversationDetail = {
  conversation,
  messages: [],
  artifacts: [],
  activeRun: { id: "run-1", status: "running" },
};

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener() {}
  close() {}
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  window.history.pushState({}, "", "/chat");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("app routes", () => {
  it("creates a conversation, lands on /chat/:id and resumes its active run", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/auth/me") return jsonResponse({ user, permissions: ["chat.use"], roles: [] });
      if (url === "/api/asr/config") {
        return jsonResponse({ enabled: false, model: null, hotkey: "", mode: "batch", streaming: false, maxDurationSeconds: 120, maxSizeBytes: 15 * 1024 * 1024 });
      }
      if (url === "/api/models") {
        return jsonResponse({ configured: true, models: [model], defaultId: model.id });
      }
      if (url === "/api/conversations" && (init?.method ?? "GET") === "GET") {
        return jsonResponse({ items: [], nextCursor: null });
      }
      if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
      if (url === "/api/datasources") return jsonResponse({ datasources: [datasource] });
      if (url === "/api/conversations" && init?.method === "POST") {
        return jsonResponse({ conversation }, 201);
      }
      if (url === `/api/conversations/${conversation.id}/messages` && init?.method === "POST") {
        return jsonResponse({ runId: "run-1", position: 1 }, 202);
      }
      if (url === `/api/conversations/${conversation.id}`) return jsonResponse(detail);
      throw new Error(`unexpected request: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const browser = userEvent.setup();

    render(<App />);

    const exampleButton = await screen.findByRole(
      "button",
      { name: /先了解数据结构/ },
      { timeout: 10_000 },
    );
    await waitFor(() => expect(exampleButton).toBeEnabled());
    await browser.click(exampleButton);

    expect(await screen.findByText("第一会话", {}, { timeout: 5_000 })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe(`/chat/${conversation.id}`));
    await waitFor(() =>
      expect(FakeEventSource.instances.map((instance) => instance.url)).toContain(
        "/api/runs/run-1/stream",
      ),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/conversations",
      expect.objectContaining({ method: "POST" }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/conversations/${conversation.id}/messages`,
      expect.objectContaining({ method: "POST" }),
    );

    const postCount = fetchMock.mock.calls.filter(
      ([input, init]) => String(input) === "/api/conversations" && init?.method === "POST",
    ).length;
    await browser.click(screen.getByRole("button", { name: "新建对话" }));
    await waitFor(() => expect(window.location.pathname).toBe("/chat"));
    expect(
      fetchMock.mock.calls.filter(
        ([input, init]) => String(input) === "/api/conversations" && init?.method === "POST",
      ),
    ).toHaveLength(postCount);
  }, 15_000);
});

describe("public share route", () => {
  it("renders /s/:token without loading the session", async () => {
    window.history.pushState({}, "", "/s/pub-token");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/public/shares/pub-token") {
        return jsonResponse({
          type: "conversation",
          title: "公开会话",
          messages: [{ role: "user", text: "你好" }],
          createdAt: 1,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "公开会话" }, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("你好")).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(
      "/api/auth/me",
    );
  });
});
