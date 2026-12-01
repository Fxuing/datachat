import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import SkillsPage from "./SkillsPage";
import type {
  AdminSkill,
  AdminSkillDetail,
  DatasourceSummary,
  SessionUser,
} from "../../lib/api";
import { pickSelectOption } from "../../test/select";

const admin: SessionUser = {
  id: "u-admin",
  username: "root",
  displayName: "管理员",
  role: "admin",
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

const globalSkill: AdminSkill = {
  id: "s-1",
  name: "sales-rules",
  description: "销售口径",
  scope: "global",
  datasourceId: null,
  enabled: true,
  updatedAt: 1_760_000_000_000,
};

const datasourceSkill: AdminSkill = {
  id: "s-2",
  name: "mysql-notes",
  description: "MySQL 口径",
  scope: "datasource",
  datasourceId: datasource.id,
  enabled: false,
  updatedAt: 1_760_000_000_000,
};

const detail: AdminSkillDetail = {
  ...globalSkill,
  content: "---\nname: sales-rules\ndescription: 销售口径\n---\n\n按月份统计订单金额。",
  createdAt: 1_759_000_000_000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Override = (url: string, method: string) => Response | undefined;

function stubApi(override?: Override) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const custom = override?.(url, method);
    if (custom) return custom;

    if (url === "/api/auth/me") return jsonResponse({ user: admin, permissions: [], roles: [] });
    if (url === "/api/datasources") return jsonResponse({ datasources: [datasource] });
    if (url === "/api/admin/skills" && method === "GET") {
      return jsonResponse({ skills: [globalSkill, datasourceSkill] });
    }
    if (url === "/api/admin/skills" && method === "POST") {
      return jsonResponse({ skill: { ...detail, name: "team-rules" } }, 201);
    }
    if (url === "/api/admin/skills/seed" && method === "POST") {
      return jsonResponse({ imported: 3, skipped: 1 });
    }
    if (url === "/api/admin/skills/s-1" && method === "GET") {
      return jsonResponse({ skill: detail });
    }
    if (url === "/api/admin/skills/s-1" && method === "DELETE") {
      return jsonResponse({ ok: true });
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/admin/skills"]}>
        <Routes>
          <Route path="/admin/skills" element={<SkillsPage />} />
          <Route path="/chat" element={<div>聊天页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SkillsPage", () => {
  it("renders skills with datasource names and filters by scope", async () => {
    stubApi();
    const browser = userEvent.setup();
    renderPage();

    expect(await screen.findByText("sales-rules")).toBeInTheDocument();
    expect(screen.getByText("mysql-notes")).toBeInTheDocument();
    expect(screen.getByText("demo")).toBeInTheDocument();
    expect(screen.getByText("启用")).toBeInTheDocument();
    expect(screen.getByText("停用")).toBeInTheDocument();

    await pickSelectOption(browser, screen.getByLabelText("按范围筛选"), "数据源");
    expect(screen.getByText("mysql-notes")).toBeInTheDocument();
    expect(screen.queryByText("sales-rules")).not.toBeInTheDocument();
    expect(screen.getByText("共 1 个技能")).toBeInTheDocument();

    await pickSelectOption(browser, screen.getByLabelText("按范围筛选"), "全局");
    expect(screen.getByText("sales-rules")).toBeInTheDocument();
    expect(screen.queryByText("mysql-notes")).not.toBeInTheDocument();
  });

  it("creates a skill with the expected request body", async () => {
    const fetchMock = stubApi();
    const browser = userEvent.setup();
    renderPage();

    await browser.click(await screen.findByRole("button", { name: "新建技能" }));
    const dialog = await screen.findByRole("dialog", { name: "新建技能" });

    await browser.type(within(dialog).getByLabelText("名称"), "team-rules");
    await browser.type(within(dialog).getByLabelText("描述"), "团队口径");
    await browser.type(within(dialog).getByLabelText("内容（SKILL.md）"), "按周统计");
    await browser.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/skills" && init?.method === "POST",
        ),
      ).toBe(true);
    });
    const call = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === "/api/admin/skills" && init?.method === "POST",
    );
    expect(JSON.parse(String(call![1]!.body))).toEqual({
      name: "team-rules",
      description: "团队口径",
      content: "按周统计",
      scope: "global",
      datasourceId: null,
      enabled: true,
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新建技能" })).not.toBeInTheDocument(),
    );
  });

  it("clears datasourceId when switching back to a global scope", async () => {
    const fetchMock = stubApi();
    const browser = userEvent.setup();
    renderPage();

    await browser.click(await screen.findByRole("button", { name: "新建技能" }));
    const dialog = await screen.findByRole("dialog", { name: "新建技能" });

    await browser.type(within(dialog).getByLabelText("名称"), "team-rules");
    await browser.type(within(dialog).getByLabelText("描述"), "团队口径");
    await browser.type(within(dialog).getByLabelText("内容（SKILL.md）"), "按周统计");
    await pickSelectOption(browser, within(dialog).getByLabelText("范围"), "数据源");
    await pickSelectOption(
      browser,
      within(dialog).getByLabelText("数据源"),
      "demo（MySQL）",
    );
    expect(within(dialog).getByLabelText("数据源")).toHaveTextContent("demo");

    await pickSelectOption(browser, within(dialog).getByLabelText("范围"), "全局");
    expect(within(dialog).getByLabelText("数据源")).toHaveTextContent("全局技能");

    await browser.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([input, init]) => String(input) === "/api/admin/skills" && init?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call![1]!.body))).toMatchObject({
        scope: "global",
        datasourceId: null,
      });
    });
  });

  it("asks for confirmation before deleting a skill", async () => {
    const fetchMock = stubApi();
    const browser = userEvent.setup();
    renderPage();

    await screen.findByText("sales-rules");
    await browser.click(screen.getAllByRole("button", { name: "编辑" })[0]!);
    const editor = await screen.findByRole("dialog", { name: "编辑技能" });
    await waitFor(() =>
      expect(within(editor).getByLabelText("内容（SKILL.md）")).toHaveValue(detail.content),
    );

    await browser.click(within(editor).getByRole("button", { name: "删除" }));
    const confirm = await screen.findByRole("dialog", { name: "删除技能" });
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input) === "/api/admin/skills/s-1" && init?.method === "DELETE",
      ),
    ).toBe(false);

    await browser.click(within(confirm).getByRole("button", { name: "确认删除" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/skills/s-1",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });

  it("prompts before discarding unsaved changes", async () => {
    stubApi();
    const browser = userEvent.setup();
    renderPage();

    await browser.click(await screen.findByRole("button", { name: "新建技能" }));
    const dialog = await screen.findByRole("dialog", { name: "新建技能" });
    await browser.type(within(dialog).getByLabelText("名称"), "draft-skill");

    await browser.click(within(dialog).getByRole("button", { name: "取消" }));
    const discard = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    await browser.click(within(discard).getByRole("button", { name: "放弃修改" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新建技能" })).not.toBeInTheDocument(),
    );
  });

  it("shows server validation errors inline", async () => {
    stubApi((url, method) => {
      if (url === "/api/admin/skills" && method === "POST") {
        return jsonResponse(
          {
            error: {
              code: "VALIDATION",
              message: "参数不合法",
              details: { fieldErrors: { name: ["名称需为 2-64 位小写字母、数字或短横线"] } },
            },
          },
          400,
        );
      }
      return undefined;
    });
    const browser = userEvent.setup();
    renderPage();

    await browser.click(await screen.findByRole("button", { name: "新建技能" }));
    const dialog = await screen.findByRole("dialog", { name: "新建技能" });
    await browser.type(within(dialog).getByLabelText("名称"), "Bad Name");
    await browser.type(within(dialog).getByLabelText("描述"), "描述");
    await browser.type(within(dialog).getByLabelText("内容（SKILL.md）"), "正文");
    await browser.click(within(dialog).getByRole("button", { name: "保存" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("参数不合法");
    expect(alert.textContent).toContain("名称需为 2-64 位小写字母");
    expect(screen.getByRole("dialog", { name: "新建技能" })).toBeInTheDocument();
  });

  it("seeds built-in skills after confirmation", async () => {
    const fetchMock = stubApi();
    const browser = userEvent.setup();
    renderPage();

    await browser.click(await screen.findByRole("button", { name: "恢复内置技能" }));
    const confirm = await screen.findByRole("dialog", { name: "恢复内置技能" });
    await browser.click(within(confirm).getByRole("button", { name: "确认恢复" }));

    expect(await screen.findByRole("status")).toHaveTextContent("已导入 3 个，跳过 1 个");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/skills/seed",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("shows multi-file and read-only script badges in the skills table", async () => {
    stubApi((url, method) => {
      if (url === "/api/admin/skills" && method === "GET") {
        return jsonResponse({
          skills: [
            {
              ...globalSkill,
              fileCount: 2,
              scriptCount: 1,
            },
          ],
        });
      }
      return undefined;
    });
    renderPage();

    expect(await screen.findByText("sales-rules")).toBeInTheDocument();
    expect(screen.getByText("2 个附带文件")).toBeInTheDocument();
    expect(screen.getByText("含 1 个脚本（只读）")).toBeInTheDocument();
  });

  it("previews and imports a .skill package with warnings and conflict override", async () => {
    const fetchMock = stubApi((url, method) => {
      if (url === "/api/admin/skills/import/preview" && method === "POST") {
        return jsonResponse({
          preview: {
            name: "sales-rules",
            nameValid: true,
            description: "销售口径",
            content: "---\nname: sales-rules\ndescription: 销售口径\n---\n\n正文",
            skillMdLength: 48,
            fileCount: 3,
            scriptCount: 1,
            totalBytes: 512,
            files: [
              {
                path: "references/guide.md",
                sizeBytes: 200,
                isText: true,
                isScript: false,
                sha256: "abc",
                previewContent: "# 指标指南正文",
                previewTruncated: false,
              },
              {
                path: "references/sub/deep.md",
                sizeBytes: 90,
                isText: true,
                isScript: false,
                sha256: "ghi",
                previewContent: "深层参考内容",
                previewTruncated: false,
              },
              {
                path: "scripts/calc.py",
                sizeBytes: 120,
                isText: true,
                isScript: true,
                sha256: "def",
                previewContent: "print('hello calc')",
                previewTruncated: false,
              },
            ],
            warnings: ["技能包包含 1 个脚本文件（scripts/）。当前版本仅保存并供 Agent 只读查阅，不会自动执行。"],
            existingConflicts: [{ id: "s-1", scope: "global", datasourceId: null }],
          },
        });
      }
      if (url === "/api/admin/skills/import" && method === "POST") {
        return jsonResponse({
          skill: {
            ...detail,
            fileCount: 3,
            scriptCount: 1,
            files: [],
          },
          replaced: true,
          warnings: [],
        });
      }
      return undefined;
    });
    const browser = userEvent.setup();
    renderPage();

    await browser.click(await screen.findByRole("button", { name: "导入技能包" }));
    const dialog = await screen.findByRole("dialog", { name: "导入技能包" });

    const fileInput = within(dialog).getByLabelText("选择技能包文件") as HTMLInputElement;
    const pkgFile = new File(["zip-bytes"], "sales-rules.skill", { type: "application/zip" });
    await browser.upload(fileInput, pkgFile);

    const refsDirBtn = await within(dialog).findByRole("button", { name: /^references\s+2$/ });
    expect(within(dialog).getByRole("button", { name: /^sub\s+1$/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /^scripts\s+1$/ })).toBeInTheDocument();
    expect(within(dialog).getByText("guide.md")).toBeInTheDocument();
    expect(within(dialog).getByText("deep.md")).toBeInTheDocument();
    expect(within(dialog).getByText("calc.py")).toBeInTheDocument();
    expect(within(dialog).getByText(/仅保存并供 Agent 只读查阅/)).toBeInTheDocument();

    // Collapsing a folder hides nested files while preserving sibling folders.
    await browser.click(refsDirBtn);
    expect(within(dialog).queryByText("guide.md")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("deep.md")).not.toBeInTheDocument();
    expect(within(dialog).getByText("calc.py")).toBeInTheDocument();
    await browser.click(refsDirBtn);
    expect(within(dialog).getByText("deep.md")).toBeInTheDocument();

    // Clicking files switches the right-hand preview pane.
    const previewPane = within(dialog).getByLabelText("文件预览");
    expect(within(previewPane).getByText(/正文/)).toBeInTheDocument();

    await browser.click(within(dialog).getByRole("button", { name: "references/guide.md" }));
    expect(within(previewPane).getByText("# 指标指南正文")).toBeInTheDocument();

    await browser.click(within(dialog).getByRole("button", { name: "scripts/calc.py" }));
    expect(within(previewPane).getByText("print('hello calc')")).toBeInTheDocument();

    const replaceCheckbox = within(dialog).getByLabelText("覆盖同范围同名技能") as HTMLInputElement;
    expect(replaceCheckbox.checked).toBe(true);

    await browser.click(within(dialog).getByRole("button", { name: "覆盖导入" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/skills/import" && init?.method === "POST",
        ),
      ).toBe(true);
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "已覆盖导入技能「sales-rules」（含 3 个附带文件）",
    );
  });

  it("supports viewing, editing, creating, and deleting auxiliary files inside SkillEditor", async () => {
    const currentDetail: AdminSkillDetail = {
      ...detail,
      fileCount: 1,
      scriptCount: 0,
      files: [
        {
          path: "references/guide.md",
          sizeBytes: 12,
          isText: true,
          isScript: false,
          sha256: "hash-1",
          updatedAt: 1_760_000_000_000,
        },
      ],
    };

    let guideContent = "initial guide";
    const fetchMock = stubApi((url, method) => {
      if (url === "/api/admin/skills/s-1" && method === "GET") {
        return jsonResponse({ skill: currentDetail });
      }
      if (url === "/api/admin/skills/s-1/files?path=references%2Fguide.md" && method === "GET") {
        return jsonResponse({
          file: {
            path: "references/guide.md",
            sizeBytes: guideContent.length,
            isText: true,
            isScript: false,
            sha256: "hash-1",
            updatedAt: 1_760_000_000_000,
            content: guideContent,
            truncated: false,
          },
        });
      }
      if (url === "/api/admin/skills/s-1/files?path=notes.md" && method === "GET") {
        return jsonResponse({
          file: {
            path: "notes.md",
            sizeBytes: 0,
            isText: true,
            isScript: false,
            sha256: "hash-new",
            updatedAt: 1_760_000_001_000,
            content: "",
            truncated: false,
          },
        });
      }
      if (url === "/api/admin/skills/s-1/files" && method === "PUT") {
        guideContent = "updated guide";
        currentDetail.files = [
          ...currentDetail.files!,
          ...(currentDetail.files!.some((f) => f.path === "notes.md")
            ? []
            : [
                {
                  path: "notes.md",
                  sizeBytes: 0,
                  isText: true,
                  isScript: false,
                  sha256: "hash-new",
                  updatedAt: 1_760_000_001_000,
                },
              ]),
        ];
        return jsonResponse({
          file: {
            path: "references/guide.md",
            sizeBytes: guideContent.length,
            isText: true,
            isScript: false,
            sha256: "hash-2",
            updatedAt: 1_760_000_002_000,
            content: guideContent,
            truncated: false,
          },
        });
      }
      if (url === "/api/admin/skills/s-1/files?path=references%2Fguide.md" && method === "DELETE") {
        currentDetail.files = [];
        return jsonResponse({ ok: true });
      }
      return undefined;
    });

    const browser = userEvent.setup();
    renderPage();

    await screen.findByText("sales-rules");
    await browser.click(screen.getAllByRole("button", { name: "编辑" })[0]!);
    const editor = await screen.findByRole("dialog", { name: "编辑技能" });
    await waitFor(() =>
      expect(within(editor).getByLabelText("内容（SKILL.md）")).toHaveValue(detail.content),
    );

    // Switch to auxiliary file and edit it.
    await browser.click(within(editor).getByRole("button", { name: /references\/guide\.md/ }));
    const fileEditor = await within(editor).findByLabelText("附带文件内容");
    await waitFor(() => expect(fileEditor).toHaveValue("initial guide"));
    await browser.clear(fileEditor);
    await browser.type(fileEditor, "updated guide");
    await browser.click(within(editor).getByRole("button", { name: "保存文件" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/skills/s-1/files" && init?.method === "PUT",
        ),
      ).toBe(true);
    });

    // Create a new auxiliary file.
    await browser.click(within(editor).getByRole("button", { name: "新建文件" }));
    await browser.type(within(editor).getByLabelText("新文件路径"), "notes.md");
    await browser.click(within(editor).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(within(editor).getByText(/已保存文件/)).toBeInTheDocument(),
    );

    // Switch back to references/guide.md and delete it.
    await browser.click(within(editor).getByRole("button", { name: /references\/guide\.md/ }));
    await within(editor).findByLabelText("附带文件内容");
    await browser.click(within(editor).getByRole("button", { name: "删除文件" }));
    const confirmDel = await screen.findByRole("dialog", { name: "删除附带文件" });
    await browser.click(within(confirmDel).getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/skills/s-1/files?path=references%2Fguide.md" &&
            init?.method === "DELETE",
        ),
      ).toBe(true);
    });
  });

  it("shows approved script badge and supports approving and revoking a Python script in SkillEditor", async () => {
    let approved = false;
    const scriptMeta = () => ({
      path: "scripts/calc.py",
      sizeBytes: 18,
      isText: true,
      isScript: true,
      executable: true,
      approved,
      approvedBy: approved ? "u-admin" : null,
      approvedAt: approved ? 1_760_000_000_500 : null,
      sha256: "deadbeef12345678",
      updatedAt: 1_760_000_000_000,
    });

    const fetchMock = stubApi((url, method) => {
      if (url === "/api/admin/skills" && method === "GET") {
        return jsonResponse({
          skills: [
            {
              ...globalSkill,
              fileCount: 1,
              scriptCount: 1,
              approvedScriptCount: 1,
            },
          ],
        });
      }
      if (url === "/api/admin/skills/s-1" && method === "GET") {
        return jsonResponse({
          skill: {
            ...detail,
            fileCount: 1,
            scriptCount: 1,
            approvedScriptCount: approved ? 1 : 0,
            files: [scriptMeta()],
          },
        });
      }
      if (url === "/api/admin/skills/s-1/files?path=scripts%2Fcalc.py" && method === "GET") {
        return jsonResponse({
          file: {
            ...scriptMeta(),
            content: "print('forecast')\n",
            truncated: false,
          },
        });
      }
      if (url === "/api/admin/skills/s-1/files/approve" && method === "POST") {
        approved = true;
        return jsonResponse({ file: scriptMeta() });
      }
      if (url === "/api/admin/skills/s-1/files/revoke" && method === "POST") {
        approved = false;
        return jsonResponse({ file: scriptMeta() });
      }
      return undefined;
    });

    const browser = userEvent.setup();
    renderPage();

    expect(await screen.findByText("已审核 1/1 个脚本")).toBeInTheDocument();

    await browser.click(screen.getAllByRole("button", { name: "编辑" })[0]!);
    const editor = await screen.findByRole("dialog", { name: "编辑技能" });
    await waitFor(() =>
      expect(within(editor).getByLabelText("内容（SKILL.md）")).toHaveValue(detail.content),
    );

    await browser.click(within(editor).getByRole("button", { name: /scripts\/calc\.py/ }));
    expect(await within(editor).findByText(/未审核脚本仅作只读查阅/)).toBeInTheDocument();

    await browser.click(within(editor).getByRole("button", { name: "审核并允许执行" }));
    const confirmApprove = await screen.findByRole("dialog", { name: "审核并允许执行脚本" });
    await browser.click(within(confirmApprove).getByRole("button", { name: "确认批准" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/skills/s-1/files/approve" && init?.method === "POST",
        ),
      ).toBe(true);
    });
    expect(await within(editor).findByText(/已审核 · 允许执行/)).toBeInTheDocument();

    await browser.click(within(editor).getByRole("button", { name: "撤销执行" }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/admin/skills/s-1/files/revoke" && init?.method === "POST",
        ),
      ).toBe(true);
    });
    expect(await within(editor).findByText(/未审核脚本仅作只读查阅/)).toBeInTheDocument();
  });
});
