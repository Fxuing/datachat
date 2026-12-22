import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "./AppShell";
import type { SessionUser } from "../lib/api";

const user: SessionUser = {
  id: "u-1",
  username: "alice",
  displayName: "Alice",
  role: "user",
  status: "active",
};

function renderShell(options?: {
  withTopbar?: boolean;
  initialEntry?: string;
  unreadReplies?: number;
}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/feedback/unread") {
        return new Response(JSON.stringify({ unreadReplies: options?.unreadReplies ?? 0 }));
      }
      return new Response(JSON.stringify({ notifications: [], unread: 0 }));
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[options?.initialEntry ?? "/chat"]}>
        <AppShell
          user={user}
          sidebar={<div>会话侧栏</div>}
          topbar={options?.withTopbar === false ? undefined : <span>顶栏标题</span>}
        >
          <div>主内容</div>
        </AppShell>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("AppShell desktop sidebar collapse", () => {
  it("collapses and expands the desktop sidebar and persists the preference", async () => {
    const browser = userEvent.setup();
    const { container, unmount } = renderShell();

    const aside = container.querySelector("aside");
    expect(aside).toHaveAttribute("data-collapsed", "false");
    expect(screen.queryByRole("button", { name: "展开侧边栏" })).not.toBeInTheDocument();

    await browser.click(screen.getByRole("button", { name: "收起侧边栏" }));
    expect(aside).toHaveAttribute("data-collapsed", "true");
    expect(window.localStorage.getItem("datachat:sidebar-collapsed")).toBe("1");
    expect(screen.getByRole("button", { name: "展开侧边栏" })).toBeInTheDocument();

    // Reloading the shell honors the stored collapsed state.
    unmount();
    const remounted = renderShell();
    expect(remounted.container.querySelector("aside")).toHaveAttribute("data-collapsed", "true");

    await browser.click(screen.getByRole("button", { name: "展开侧边栏" }));
    expect(remounted.container.querySelector("aside")).toHaveAttribute("data-collapsed", "false");
    expect(window.localStorage.getItem("datachat:sidebar-collapsed")).toBe("0");
  });

  it("still exposes an expand button when topbar is omitted", async () => {
    window.localStorage.setItem("datachat:sidebar-collapsed", "1");
    const browser = userEvent.setup();
    const { container } = renderShell({ withTopbar: false });

    expect(container.querySelector("aside")).toHaveAttribute("data-collapsed", "true");
    await browser.click(screen.getByRole("button", { name: "展开侧边栏" }));
    expect(container.querySelector("aside")).toHaveAttribute("data-collapsed", "false");
  });

  it("renders the guide link in the sidebar opening in a new tab and marks it active on /guide", () => {
    renderShell({ initialEntry: "/guide" });

    const guideLink = screen.getByRole("link", { name: "使用指南" });
    expect(guideLink).toHaveAttribute("href", "/guide");
    expect(guideLink).toHaveAttribute("target", "_blank");
    expect(guideLink).toHaveAttribute("rel", "noopener noreferrer");
    expect(guideLink).toHaveAttribute("aria-current", "page");
  });

  it("shows unread admin reply badge on the feedback menu item", async () => {
    renderShell({ initialEntry: "/feedback", unreadReplies: 3 });

    const feedbackLink = screen.getByRole("link", { name: /意见反馈/ });
    expect(feedbackLink).toHaveAttribute("href", "/feedback");
    expect(feedbackLink).toHaveAttribute("aria-current", "page");
    expect(await screen.findByLabelText("3 条未读回复")).toHaveTextContent("3");
  });
});
