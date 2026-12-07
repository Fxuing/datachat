import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import GuidePage from "./GuidePage";
import type { SessionUser } from "../lib/api";

const clipboardMock = vi.hoisted(() => ({
  copyToClipboard: vi.fn(async () => true),
}));

vi.mock("../lib/clipboard", () => ({
  copyToClipboard: clipboardMock.copyToClipboard,
}));

const memberUser: SessionUser = {
  id: "u-member",
  username: "alice",
  displayName: "Alice",
  role: "user",
  status: "active",
};

const adminUser: SessionUser = {
  id: "u-admin",
  username: "root",
  displayName: "管理员",
  role: "admin",
  status: "active",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function ChatTargetProbe() {
  const location = useLocation();
  return (
    <div>
      <span data-testid="chat-path">{location.pathname}</span>
      <span data-testid="chat-state">{JSON.stringify(location.state ?? null)}</span>
    </div>
  );
}

function renderGuidePage(user: SessionUser, initialEntry = "/guide") {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    if (url === "/api/auth/me" && method === "GET") {
      return jsonResponse({ user, permissions: [], roles: [] });
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/guide" element={<GuidePage />} />
          <Route path="/guide/:slug" element={<GuidePage />} />
          <Route path="/chat" element={<ChatTargetProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  clipboardMock.copyToClipboard.mockClear();
});

describe("GuidePage Help Center", () => {
  it("renders categorized home for members, hides admin docs, and navigates into detail page", async () => {
    const browser = userEvent.setup();
    renderGuidePage(memberUser, "/guide");

    expect(await screen.findByRole("heading", { name: /使用手册/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "入门与对话问数" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "高级分析与可视化" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Python 统计与高级图表/ })).toHaveAttribute(
      "href",
      "/guide/python-analysis",
    );
    expect(screen.queryByRole("heading", { name: "平台管理与治理" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "开放平台文档" })).not.toBeInTheDocument();

    await browser.click(
      within(screen.getByRole("main")).getByRole("link", { name: /第一次对话问数与数据目录/ }),
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "第一次对话问数与数据目录" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "操作步骤" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "常见问题" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /上一篇/ })).toHaveAttribute("href", "/guide/overview");
    expect(screen.getByRole("link", { name: /下一篇/ })).toHaveAttribute(
      "href",
      "/guide/results-charts",
    );
  });

  it("blocks members from viewing admin article slugs or #admin-* legacy hashes", async () => {
    const { unmount } = renderGuidePage(memberUser, "/guide/admin-rls");

    expect(
      await screen.findByRole("heading", { name: "未找到该指南或当前账号无权限查看" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/按条件过滤（scoped）/)).not.toBeInTheDocument();

    unmount();
    renderGuidePage(memberUser, "/guide#admin-onboarding");
    expect(await screen.findByRole("heading", { name: /使用手册/ })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "5 步完成平台上线配置" })).not.toBeInTheDocument();
  });

  it("shows admin category, /open-docs link, and RLS field specs for admins", async () => {
    const browser = userEvent.setup();
    renderGuidePage(adminUser, "/guide/admin-rls");

    expect(
      await screen.findByRole("heading", { name: "行级数据权限（RLS）策略与 SQL 预览" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "开放平台文档" })).toHaveAttribute("href", "/open-docs");
    expect(screen.getByText("按条件过滤（scoped）")).toBeInTheDocument();
    expect(screen.getByText("所有人可见（public）")).toBeInTheDocument();
    expect(screen.getByText("拒绝访问（denied）")).toBeInTheDocument();

    await browser.click(screen.getByRole("link", { name: /下一篇/ }));
    expect(
      await screen.findByRole("heading", { name: "技能包导入、MCP 服务器与开放平台" }),
    ).toBeInTheDocument();
  });

  it("redirects legacy #scheduled hash to /guide/scheduled-tasks detail page", async () => {
    renderGuidePage(memberUser, "/guide#scheduled");

    expect(
      await screen.findByRole("heading", { level: 1, name: "定时任务、执行历史与站内通知" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "关键配置与规则说明" })).toBeInTheDocument();
  });

  it("supports global search across articles and resetting empty search state", async () => {
    const browser = userEvent.setup();
    renderGuidePage(memberUser, "/guide");

    const searchInput = await screen.findByRole("textbox", { name: "搜索帮助文档" });
    await browser.type(searchInput, "表头");

    expect(screen.getByRole("heading", { name: "搜索结果" })).toBeInTheDocument();
    await browser.click(
      within(screen.getByRole("main")).getByRole("link", {
        name: /Excel \/ CSV 表格分析与表头调整/,
      }),
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Excel / CSV 表格分析与表头调整" }),
    ).toBeInTheDocument();

    await browser.type(screen.getByRole("textbox", { name: "搜索帮助文档" }), "不存在的词条xyz");
    expect(screen.getByText(/没有找到与「不存在的词条xyz」相关的文档/)).toBeInTheDocument();
    await browser.click(screen.getByRole("button", { name: "重置搜索" }));

    expect(
      await screen.findByRole("heading", { name: "Excel / CSV 表格分析与表头调整" }),
    ).toBeInTheDocument();
  });

  it("copies example prompt and navigates to /chat with draftPrompt and chatMode from detail view", async () => {
    const browser = userEvent.setup();
    renderGuidePage(memberUser, "/guide/excel-csv-analysis");

    expect(
      await screen.findByRole("heading", { name: "Excel / CSV 表格分析与表头调整" }),
    ).toBeInTheDocument();

    const copyButtons = screen.getAllByRole("button", { name: "复制" });
    await browser.click(copyButtons[0]!);
    expect(clipboardMock.copyToClipboard).toHaveBeenCalledWith(
      "先检查已上传表格的列名、行数、缺失值和异常值，再按核心分类做汇总统计。",
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "已复制" })).toBeInTheDocument());

    const tryButtons = screen.getAllByRole("button", { name: "带入对话试试" });
    await browser.click(tryButtons[0]!);

    expect(await screen.findByTestId("chat-path")).toHaveTextContent("/chat");
    expect(screen.getByTestId("chat-state")).toHaveTextContent(
      JSON.stringify({
        draftPrompt: "先检查已上传表格的列名、行数、缺失值和异常值，再按核心分类做汇总统计。",
        chatMode: "file",
      }),
    );
  });

  it("finds and opens Python, ECharts, and Mermaid guides via search", async () => {
    const browser = userEvent.setup();
    renderGuidePage(memberUser, "/guide");

    const searchInput = await screen.findByRole("textbox", { name: "搜索帮助文档" });

    await browser.type(searchInput, "pandas");
    await browser.click(
      within(screen.getByRole("main")).getByRole("link", {
        name: /Python 高阶分析/,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Python 高阶分析（pandas / numpy / scipy / scikit-learn / matplotlib）",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("scipy / statsmodels")).toBeInTheDocument();
    expect(screen.getByText("scikit-learn")).toBeInTheDocument();

    await browser.type(screen.getByRole("textbox", { name: "搜索帮助文档" }), "ECharts");
    await browser.click(
      within(screen.getByRole("main")).getByRole("link", {
        name: /ECharts 交互式数据图表/,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "ECharts 交互式数据图表（切换图型、排序与下钻）",
      }),
    ).toBeInTheDocument();

    await browser.type(screen.getByRole("textbox", { name: "搜索帮助文档" }), "Mermaid");
    await browser.click(
      within(screen.getByRole("main")).getByRole("link", {
        name: /Mermaid 结构图、ER 图与业务流程图/,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Mermaid 结构图、ER 图与业务流程图",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("erDiagram")).toBeInTheDocument();
  });

  it("documents analysis.code.run and skill.script.run in admin-rbac for admins", async () => {
    renderGuidePage(adminUser, "/guide/admin-rbac");

    expect(
      await screen.findByRole("heading", { level: 1, name: "组织部门、角色权限与数据源授权" }),
    ).toBeInTheDocument();
    expect(screen.getByText("analysis.code.run")).toBeInTheDocument();
    expect(screen.getByText("skill.use / skill.script.run")).toBeInTheDocument();
  });
});
