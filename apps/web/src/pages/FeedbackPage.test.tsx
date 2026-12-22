import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import FeedbackPage from "./FeedbackPage";
import { ToastProvider } from "../components/ui/toast";
import type { FeedbackDetail, FeedbackSummary } from "../lib/api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPage(initialEntry = "/feedback") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/feedback" element={<FeedbackPage />} />
            <Route path="/feedback/:feedbackId" element={<FeedbackPage />} />
            <Route path="/chat" element={<p>对话页</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FeedbackPage", () => {
  it("lists feedback, validates invalid attachment extensions, creates feedback, and supports follow-up replies", async () => {
    const now = 1_760_000_000_000;
    const item: FeedbackSummary = {
      id: "fb-1",
      userId: "u-1",
      category: "bug",
      title: "图表显示异常",
      status: "in_progress",
      messageCount: 2,
      attachmentCount: 0,
      hasUnreadReply: true,
      lastMessageAt: now + 1000,
      lastAdminReplyAt: now + 1000,
      lastUserMessageAt: now,
      createdAt: now,
      updatedAt: now + 1000,
    };
    const detail: FeedbackDetail = {
      ...item,
      messages: [
        {
          id: "m-1",
          feedbackId: "fb-1",
          authorUserId: "u-1",
          authorRole: "user",
          authorName: "Alice",
          content: "柱状图标签重叠",
          attachments: [],
          createdAt: now,
        },
        {
          id: "m-2",
          feedbackId: "fb-1",
          authorUserId: "u-admin",
          authorRole: "admin",
          authorName: "管理员",
          content: "已复现，正在修复",
          attachments: [],
          createdAt: now + 1000,
        },
      ],
    };

    const listItems = [item];
    const detailsById = new Map<string, FeedbackDetail>([["fb-1", detail]]);
    let unreadReplies = 1;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/auth/me") {
        return jsonResponse({
          user: { id: "u-1", username: "alice", displayName: "Alice", role: "user", status: "active" },
          permissions: ["chat.use"],
          roles: [],
        });
      }
      if (url === "/api/notifications") {
        return jsonResponse({ notifications: [], unread: 0 });
      }
      if (url === "/api/conversations") {
        return jsonResponse({ items: [], nextCursor: null });
      }
      if (url === "/api/feedback/unread") {
        return jsonResponse({ unreadReplies });
      }
      if (url.startsWith("/api/feedback?") && method === "GET") {
        return jsonResponse({ items: listItems, total: listItems.length, unreadReplies });
      }
      if (url === "/api/feedback/fb-1" && method === "GET") {
        unreadReplies = 0;
        item.hasUnreadReply = false;
        return jsonResponse({ feedback: { ...detail, hasUnreadReply: false } });
      }
      if (url === "/api/feedback/fb-2" && method === "GET") {
        const found = detailsById.get("fb-2");
        if (found) return jsonResponse({ feedback: found });
      }
      if (url === "/api/feedback/fb-1/messages" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { content: string };
        const msg = {
          id: `m-${detail.messages.length + 1}`,
          feedbackId: "fb-1",
          authorUserId: "u-1",
          authorRole: "user" as const,
          authorName: "Alice",
          content: body.content,
          attachments: [],
          createdAt: now + 2000,
        };
        detail.messages = [...detail.messages, msg];
        detail.messageCount = detail.messages.length;
        return jsonResponse({ feedback: detail, message: msg }, 201);
      }
      if (url === "/api/feedback" && method === "POST") {
        const created: FeedbackDetail = {
          ...item,
          id: "fb-2",
          title: "新增导出格式",
          category: "feature",
          status: "open",
          messageCount: 1,
          hasUnreadReply: false,
          messages: [
            {
              id: "m-new",
              feedbackId: "fb-2",
              authorUserId: "u-1",
              authorRole: "user",
              authorName: "Alice",
              content: "希望支持导出 PDF",
              attachments: [],
              createdAt: now + 3000,
            },
          ],
        };
        listItems.unshift(created);
        detailsById.set(created.id, created);
        return jsonResponse({ feedback: created }, 201);
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup({ applyAccept: false });
    renderPage();

    expect(await screen.findByText("图表显示异常")).toBeInTheDocument();
    expect(screen.getByText("有新回复")).toBeInTheDocument();

    // Open create dialog and verify body padding and disallowed file extension validation.
    await user.click(screen.getAllByRole("button", { name: "提交反馈" })[0]!);
    const titleInput = screen.getByLabelText("标题");
    const bodyContainer = titleInput.closest("div.overflow-y-auto");
    expect(bodyContainer).toHaveClass("px-5", "py-4");
    const fileInput = screen.getByTestId("feedback-file-input") as HTMLInputElement;
    // Bypass accept attribute to test JS validation directly.
    const badFile = new File(["<svg/>"], "evil.svg", { type: "image/svg+xml" });
    await user.upload(fileInput, badFile);
    expect(await screen.findByRole("alert")).toHaveTextContent("不支持「evil.svg」的格式");

    await user.type(screen.getByLabelText("标题"), "新增导出格式");
    await user.type(screen.getByLabelText("详细描述"), "希望支持导出 PDF");
    const submitButtons = screen.getAllByRole("button", { name: "提交反馈" });
    await user.click(submitButtons[submitButtons.length - 1]!);

    expect(await screen.findByText("希望支持导出 PDF")).toBeInTheDocument();

    // Navigate back to fb-1 and send a follow-up message.
    await user.click(screen.getByText("图表显示异常"));
    expect(await screen.findByText("已复现，正在修复")).toBeInTheDocument();

    await user.type(screen.getByLabelText("补充留言"), "好的，谢谢跟进");
    await user.click(screen.getByRole("button", { name: "发送留言" }));
    await waitFor(() => {
      expect(screen.getByText("好的，谢谢跟进")).toBeInTheDocument();
    });

    // Ctrl+Enter submits, while IME composing Enter does not.
    const replyBox = screen.getByLabelText("补充留言");
    await user.type(replyBox, "IME 防误触测试");
    fireEvent.keyDown(replyBox, { key: "Enter", ctrlKey: true, isComposing: true });
    expect(replyBox).toHaveValue("IME 防误触测试");
    expect(screen.queryByText("IME 防误触测试", { selector: "div" })).not.toBeInTheDocument();

    fireEvent.keyDown(replyBox, { key: "Enter", ctrlKey: true, isComposing: false });
    await waitFor(() => {
      expect(screen.getByText("IME 防误触测试", { selector: "div" })).toBeInTheDocument();
    });

    // Dirty create dialog asks for confirmation before discarding draft.
    await user.click(screen.getAllByRole("button", { name: "提交反馈" })[0]!);
    await user.type(screen.getByLabelText("标题"), "未保存的草稿");
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(await screen.findByText("放弃未保存的反馈内容？")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "放弃并关闭" }));
    await waitFor(() => {
      expect(screen.queryByLabelText("标题")).not.toBeInTheDocument();
    });
  });

  it("disables follow-up input when ticket is closed", async () => {
    const now = 1_760_000_000_000;
    const closedDetail: FeedbackDetail = {
      id: "fb-closed",
      userId: "u-1",
      category: "question",
      title: "已关闭咨询",
      status: "closed",
      messageCount: 1,
      attachmentCount: 0,
      hasUnreadReply: false,
      lastMessageAt: now,
      lastAdminReplyAt: null,
      lastUserMessageAt: now,
      createdAt: now,
      updatedAt: now,
      messages: [
        {
          id: "m-1",
          feedbackId: "fb-closed",
          authorUserId: "u-1",
          authorRole: "user",
          authorName: "Alice",
          content: "如何重置密码",
          attachments: [],
          createdAt: now,
        },
      ],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/auth/me") {
          return jsonResponse({
            user: { id: "u-1", username: "alice", displayName: "Alice", role: "user", status: "active" },
            permissions: ["chat.use"],
            roles: [],
          });
        }
        if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
        if (url === "/api/conversations") return jsonResponse({ items: [], nextCursor: null });
        if (url === "/api/feedback/unread") return jsonResponse({ unreadReplies: 0 });
        if (url.startsWith("/api/feedback?")) {
          return jsonResponse({ items: [closedDetail], total: 1, unreadReplies: 0 });
        }
        if (url === "/api/feedback/fb-closed") {
          return jsonResponse({ feedback: closedDetail });
        }
        throw new Error(`unexpected request: ${url}`);
      }),
    );

    renderPage("/feedback/fb-closed");
    expect(await screen.findByText("该反馈已关闭，如需继续沟通请提交新的反馈。")).toBeInTheDocument();
    expect(screen.queryByLabelText("补充留言")).not.toBeInTheDocument();
  });
});
