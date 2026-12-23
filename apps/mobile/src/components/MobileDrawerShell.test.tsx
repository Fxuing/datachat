import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrandingProvider } from "./BrandingProvider";
import { MobileDrawerShell, useMobileDrawer } from "./MobileDrawerShell";
import { ToastProvider } from "./ui/toast";

function DummyChat() {
  const { openDrawer } = useMobileDrawer();
  return (
    <div>
      <button type="button" onClick={openDrawer}>
        打开侧边栏
      </button>
      <div>CHAT_BODY</div>
    </div>
  );
}

function renderShell() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BrandingProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={["/chat"]}>
            <Routes>
              <Route element={<MobileDrawerShell />}>
                <Route path="/chat" element={<DummyChat />} />
                <Route path="/reports" element={<div>REPORTS_BODY</div>} />
                <Route path="/me" element={<div>ME_BODY</div>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </BrandingProvider>
    </QueryClientProvider>,
  );
}

function stubApiFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/api/public/branding")) {
        return new Response(JSON.stringify({ title: "DataChat" }), { status: 200 });
      }
      if (url.includes("/api/auth/me")) {
        return new Response(
          JSON.stringify({
            user: { id: "u1", username: "alice", displayName: "张警官", role: "user", status: "active" },
            permissions: ["chat.use"],
            roles: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/notifications")) {
        return new Response(JSON.stringify({ notifications: [], unread: 3 }), { status: 200 });
      }
      if (url.includes("/api/conversations")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "c1",
                datasourceId: "ds1",
                title: "昨日警情汇总",
                modelId: null,
                thinkingLevel: "off",
                status: "active",
                createdAt: Date.now(),
                updatedAt: Date.now(),
                lastMessageAt: Date.now(),
              },
            ],
            nextCursor: null,
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    }),
  );
}

describe("MobileDrawerShell", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens left sidebar from menu button without bottom tab bar and closes via backdrop", async () => {
    stubApiFetch();
    const user = userEvent.setup();
    renderShell();

    expect(screen.queryByRole("navigation", { name: "主导航" })).not.toBeInTheDocument();

    const sidebar = screen.getByLabelText("侧边导航");
    expect(sidebar).toHaveAttribute("aria-hidden", "true");

    await user.click(screen.getByRole("button", { name: "打开侧边栏" }));

    expect(sidebar).toHaveAttribute("aria-hidden", "false");
    expect(screen.getByText("新对话")).toBeInTheDocument();
    expect(screen.getByText("分析报告")).toBeInTheDocument();
    expect(screen.getByText("消息通知")).toBeInTheDocument();
    expect(screen.getByText("最近")).toBeInTheDocument();
    expect(await screen.findByText("昨日警情汇总")).toBeInTheDocument();
    expect(await screen.findByText("张警官")).toBeInTheDocument();
    expect(await screen.findByLabelText("3 条未读通知")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "关闭侧边栏" }));
    expect(sidebar).toHaveAttribute("aria-hidden", "true");
  });

  it("opens sidebar on horizontal right-swipe touch gesture", () => {
    stubApiFetch();
    renderShell();

    const sidebar = screen.getByLabelText("侧边导航");
    const chatBody = screen.getByText("CHAT_BODY");

    expect(sidebar).toHaveAttribute("aria-hidden", "true");

    fireEvent.touchStart(chatBody, { touches: [{ clientX: 20, clientY: 200 }] });
    fireEvent.touchMove(chatBody, { touches: [{ clientX: 160, clientY: 205 }] });
    fireEvent.touchEnd(chatBody);

    expect(sidebar).toHaveAttribute("aria-hidden", "false");
  });
});
