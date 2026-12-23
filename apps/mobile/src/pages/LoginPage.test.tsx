import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrandingProvider } from "../components/BrandingProvider";
import { ToastProvider } from "../components/ui/toast";
import { setServerBaseUrl, setStreamTransport } from "../lib/platform";
import LoginPage from "./LoginPage";

function renderLogin() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BrandingProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={["/login"]}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/chat" element={<div>CHAT_HOME</div>} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </BrandingProvider>
    </QueryClientProvider>,
  );
}

describe("LoginPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setServerBaseUrl("");
    setStreamTransport("auto");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders hero design, toggles password visibility, and saves connection settings", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ title: "DataChat" }), { status: 200 })),
    );
    const user = userEvent.setup();
    renderLogin();

    expect(screen.getByText("用自然语言")).toBeInTheDocument();
    expect(screen.getByText("数据安全 · 专业可靠")).toBeInTheDocument();

    const pwdInput = screen.getByPlaceholderText("请输入密码");
    expect(pwdInput).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "显示密码" }));
    expect(pwdInput).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "连接设置" }));
    expect(screen.getByRole("dialog", { name: "连接设置" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("服务地址（同源 H5 请留空）"), "https://data.police.local");
    await user.click(screen.getByText("仅轮询模式"));
    await user.click(screen.getByRole("button", { name: "保存设置" }));

    expect(window.localStorage.getItem("datachat.mobile.serverUrl")).toBe(
      "https://data.police.local",
    );
    expect(window.localStorage.getItem("datachat.mobile.transport")).toBe("poll");
  });

  it("submits credentials and navigates to /chat on success", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/api/public/branding")) {
        return new Response(JSON.stringify({ title: "DataChat" }), { status: 200 });
      }
      if (url.includes("/api/auth/login")) {
        return new Response(
          JSON.stringify({
            user: { id: "u1", username: "alice", displayName: "Alice", role: "user", status: "active" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/auth/me")) {
        return new Response(
          JSON.stringify({
            user: { id: "u1", username: "alice", displayName: "Alice", role: "user", status: "active" },
            permissions: ["chat.use"],
            roles: [],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByPlaceholderText("请输入用户名"), "alice");
    await user.type(screen.getByPlaceholderText("请输入密码"), "secret-123");
    await user.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(screen.getByText("CHAT_HOME")).toBeInTheDocument();
    });
  });

  it("shows inline error alert when login fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/api/public/branding")) {
          return new Response(JSON.stringify({ title: "DataChat" }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ error: { code: "AUTH_FAILED", message: "用户名或密码错误" } }),
          { status: 401 },
        );
      }),
    );

    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByPlaceholderText("请输入用户名"), "alice");
    await user.type(screen.getByPlaceholderText("请输入密码"), "wrong-pass");
    await user.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("用户名或密码错误");
  });
});
