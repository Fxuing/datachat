import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import FeedbackAdminPage from "./FeedbackAdminPage";
import { ToastProvider } from "../../components/ui/toast";
import type { AdminFeedbackDetail } from "../../lib/api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPage(initialEntry = "/admin/feedback") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/admin/feedback" element={<FeedbackAdminPage />} />
            <Route path="/admin/feedback/:feedbackId" element={<FeedbackAdminPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FeedbackAdminPage", () => {
  it("lists feedback, replies to user, and deletes with confirmation dialog", async () => {
    const now = 1_760_000_000_000;
    const detail: AdminFeedbackDetail = {
      id: "fb-1",
      userId: "u-alice",
      username: "alice",
      displayName: "Alice",
      category: "bug",
      title: "查询超时提示不清晰",
      status: "open",
      messageCount: 1,
      attachmentCount: 0,
      hasUnreadReply: false,
      hasUnreadForAdmin: true,
      lastMessageAt: now,
      lastAdminReplyAt: null,
      lastUserMessageAt: now,
      createdAt: now,
      updatedAt: now,
      messages: [
        {
          id: "m-1",
          feedbackId: "fb-1",
          authorUserId: "u-alice",
          authorRole: "user",
          authorName: "Alice",
          content: "大表查询超过 30 秒只提示错误",
          attachments: [],
          createdAt: now,
        },
      ],
    };
    const items = [detail];
    let deleted = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/auth/me") {
        return jsonResponse({
          user: { id: "u-admin", username: "admin", displayName: "管理员", role: "admin", status: "active" },
          permissions: ["admin.feedback"],
          roles: [],
        });
      }
      if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
      if (url === "/api/feedback/unread") {
        return jsonResponse({ unreadReplies: 0, adminUnread: deleted ? 0 : 1 });
      }
      if (url.startsWith("/api/admin/feedback?") && method === "GET") {
        return jsonResponse({
          items: deleted ? [] : items,
          total: deleted ? 0 : items.length,
          stats: {
            open: deleted ? 0 : items.filter((i) => i.status === "open").length,
            inProgress: deleted ? 0 : items.filter((i) => i.status === "in_progress").length,
            resolved: 0,
            closed: 0,
            unread: deleted ? 0 : 1,
          },
        });
      }
      if (url === "/api/admin/feedback/fb-1" && method === "GET") {
        return jsonResponse({ feedback: { ...detail, hasUnreadForAdmin: false } });
      }
      if (url === "/api/admin/feedback/fb-1/messages" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { content: string };
        const msg = {
          id: "m-2",
          feedbackId: "fb-1",
          authorUserId: "u-admin",
          authorRole: "admin" as const,
          authorName: "管理员",
          content: body.content,
          attachments: [],
          createdAt: now + 1000,
        };
        detail.status = "in_progress";
        detail.messages = [...detail.messages, msg];
        detail.messageCount = detail.messages.length;
        return jsonResponse({ feedback: detail, message: msg }, 201);
      }
      if (url === "/api/admin/feedback/fb-1" && method === "DELETE") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText("查询超时提示不清晰")).toBeInTheDocument();
    await user.click(screen.getByText("查询超时提示不清晰"));
    expect(await screen.findByText("大表查询超过 30 秒只提示错误")).toBeInTheDocument();

    await user.type(screen.getByLabelText("管理员回复内容"), "已优化超时提示文案");
    await user.click(screen.getByRole("button", { name: "发送回复" }));
    expect(await screen.findByText("已优化超时提示文案")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "删除反馈" }));
    expect(await screen.findByText("确认删除")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.getByText("没有匹配的反馈记录")).toBeInTheDocument();
    });
  });
});
