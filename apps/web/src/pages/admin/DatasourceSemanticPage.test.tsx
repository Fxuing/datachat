import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DatasourceSemanticPage from "./DatasourceSemanticPage";
import type { SessionUser } from "../../lib/api";

const admin: SessionUser = {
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

function makeHealthOverview(overrides: Record<string, unknown> = {}) {
  return {
    range: { days: 7, from: 1_760_000_000_000, to: 1_760_604_800_000 },
    readiness: {
      score: 76,
      grade: "good",
      schemaAvailable: true,
      schemaStale: false,
      tableCount: 2,
      columnCount: 8,
      priorityTables: [],
      dimensions: [
        { key: "readability", label: "Schema 可读性", score: 80, weight: 0.35, summary: "表注释 2/2" },
        { key: "relations", label: "关联清晰度", score: 50, weight: 0.25, summary: "1/2 张表已关联" },
        { key: "ambiguity", label: "口径清晰度", score: 90, weight: 0.2, summary: "无明显风险" },
        { key: "coverage", label: "知识与金标覆盖", score: 80, weight: 0.2, summary: "指标 1" },
      ],
      issues: [],
    },
    benchmarks: { total: 0, draft: 0, verified: 0, drifted: 0, archived: 0 },
    latestEvalRun: null,
    latestCompletedEvalRun: null,
    previousCompletedEvalRun: null,
    semanticStaleSinceLastEval: false,
    recentTrend: [],
    runtime: {
      runs: { total: 4, ok: 4, error: 0, aborted: 0, successRate: 1 },
      queries: {
        total: 5,
        ok: 4,
        rejected: 0,
        error: 1,
        timeout: 0,
        emptyResultCount: 0,
        emptyResultRate: 0,
        firstPassSqlRate: 0.75,
        avgSqlPerRun: 1.25,
      },
      feedback: { positive: 1, negative: 1, pendingNegative: 1, pendingPositive: 0 },
    },
    staleKnowledge: { metrics: [], relations: [], examples: [] },
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DatasourceSemanticPage", () => {
  it("creates a metric and previews recall block", async () => {
    const metrics: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/auth/me") return jsonResponse({ user: admin, permissions: [], roles: [] });
      if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
      if (url.startsWith("/api/admin/datasources/ds-1/health?") && (init?.method ?? "GET") === "GET") {
        return jsonResponse(makeHealthOverview());
      }
      if (url === "/api/admin/datasources/ds-1/semantic" && (init?.method ?? "GET") === "GET") {
        return jsonResponse({
          datasource: { id: "ds-1", name: "电商主库", type: "mysql" },
          metrics,
          relations: [],
          tables: [{ name: "orders", comment: "订单表", columns: ["id", "pay_amount", "paid_at"] }],
        });
      }
      if (url === "/api/admin/datasources/ds-1/semantic/metrics" && init?.method === "POST") {
        const payload = JSON.parse(String(init.body));
        const created = {
          id: "m-1",
          datasourceId: "ds-1",
          name: payload.name,
          synonyms: payload.synonyms ?? [],
          description: payload.description ?? null,
          sqlExpression: payload.sqlExpression,
          tableName: payload.tableName ?? null,
          defaultFilters: payload.defaultFilters ?? [],
          timeColumn: payload.timeColumn ?? null,
          unit: payload.unit ?? null,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        };
        metrics.push(created);
        return jsonResponse({ metric: created }, 201);
      }
      if (url === "/api/admin/datasources/ds-1/semantic/preview" && init?.method === "POST") {
        return jsonResponse({
          text: "<semantic_layer>\n- GMV｜公式：`SUM(orders.pay_amount)`\n</semantic_layer>",
          metricIds: ["m-1"],
          relationIds: [],
        });
      }
      throw new Error(`unexpected request: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const browser = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin/datasources/ds-1/semantic"]}>
          <Routes>
            <Route
              path="/admin/datasources/:datasourceId/semantic"
              element={<DatasourceSemanticPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/指标与语义层 · 电商主库/)).toBeInTheDocument();

    await browser.click(screen.getByRole("button", { name: "新建指标" }));
    await browser.type(screen.getByLabelText("指标名称 *"), "GMV");
    await browser.type(screen.getByLabelText("SQL 计算表达式 *"), "SUM(orders.pay_amount)");
    await browser.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("GMV")).toBeInTheDocument();

    await browser.type(screen.getByLabelText("测试提问"), "统计上月 GMV");
    await browser.click(screen.getByRole("button", { name: "测试召回" }));

    await waitFor(() =>
      expect(screen.getByText(/<semantic_layer>/)).toBeInTheDocument(),
    );
  });

  it("promotes negative user feedback into a verified Few-Shot SQL example", async () => {
    const examples: Array<Record<string, unknown>> = [];
    let postedPayload: Record<string, unknown> | null = null;
    const feedbackItems = [
      {
        id: "fb-1",
        runId: "run-bad-1",
        conversationId: "conv-1",
        conversationTitle: "复购统计",
        username: "alice",
        displayName: "Alice",
        rating: -1,
        comment: "忘记加 status = 'paid' 条件",
        reviewStatus: "pending",
        reviewedAt: null,
        prompt: "统计各城市复购客户数",
        runStatus: "ok",
        sqlQueries: [
          {
            sql: "SELECT city, COUNT(*) FROM orders GROUP BY city LIMIT 50",
            status: "ok",
            rowCount: 3,
            errorMessage: null,
          },
        ],
        promotedExampleId: null,
        createdAt: 1_760_000_000_000,
        updatedAt: 1_760_000_000_000,
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/auth/me") return jsonResponse({ user: admin, permissions: [], roles: [] });
      if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
      if (url.startsWith("/api/admin/datasources/ds-1/health?") && method === "GET") {
        return jsonResponse(makeHealthOverview());
      }
      if (url === "/api/admin/datasources/ds-1/semantic" && method === "GET") {
        return jsonResponse({
          datasource: { id: "ds-1", name: "电商主库", type: "mysql" },
          metrics: [],
          relations: [],
          examples,
          feedbackSummary: {
            pendingNegative: feedbackItems.filter((i) => i.reviewStatus === "pending").length,
            pendingPositive: 0,
            totalExamples: examples.length,
            enabledExamples: examples.length,
          },
          tables: [],
        });
      }
      if (url.startsWith("/api/admin/datasources/ds-1/semantic/feedback") && method === "GET") {
        return jsonResponse({
          items: feedbackItems.filter((i) => i.reviewStatus === "pending"),
          summary: {
            pendingNegative: feedbackItems.filter((i) => i.reviewStatus === "pending").length,
            pendingPositive: 0,
            totalExamples: examples.length,
            enabledExamples: examples.length,
          },
        });
      }
      if (url === "/api/admin/datasources/ds-1/semantic/examples" && method === "POST") {
        postedPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const created = {
          id: "ex-1",
          datasourceId: "ds-1",
          question: postedPayload.question,
          sqlText: postedPayload.sqlText,
          notes: postedPayload.notes ?? null,
          tables: ["orders"],
          source: postedPayload.source ?? "manual",
          sourceRunId: postedPayload.sourceRunId ?? null,
          enabled: true,
          useCount: 0,
          lastUsedAt: null,
          createdAt: 1,
          updatedAt: 1,
        };
        examples.push(created);
        feedbackItems[0]!.reviewStatus = "promoted";
        return jsonResponse({ example: created }, 201);
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const browser = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin/datasources/ds-1/semantic"]}>
          <Routes>
            <Route
              path="/admin/datasources/:datasourceId/semantic"
              element={<DatasourceSemanticPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText(/指标与语义层 · 电商主库/);
    await browser.click(screen.getByRole("tab", { name: /问答反馈沉淀/ }));

    expect(await screen.findByText(/忘记加 status = 'paid' 条件/)).toBeInTheDocument();
    await browser.click(screen.getByRole("button", { name: "纠错并沉淀 SQL" }));

    const sqlInput = await screen.findByLabelText("标准只读 SQL *");
    expect(sqlInput).toHaveValue("SELECT city, COUNT(*) FROM orders GROUP BY city LIMIT 50");
    await browser.clear(sqlInput);
    await browser.type(
      sqlInput,
      "SELECT city, COUNT(*) FROM orders WHERE status = 'paid' GROUP BY city LIMIT 50",
    );
    await browser.click(
      screen.getByRole("checkbox", { name: /同步加入本数据源金标回归集/ }),
    );
    await browser.click(screen.getByRole("button", { name: "校验并保存" }));

    await waitFor(() => {
      expect(postedPayload).toMatchObject({
        question: "统计各城市复购客户数",
        sqlText:
          "SELECT city, COUNT(*) FROM orders WHERE status = 'paid' GROUP BY city LIMIT 50",
        source: "feedback_fix",
        sourceRunId: "run-bad-1",
        alsoAddBenchmark: true,
      });
    });

    // Switch to SQL Examples tab and verify the promoted item is visible.
    await browser.click(screen.getByRole("tab", { name: /SQL 示例库/ }));
    expect(await screen.findByText("纠错沉淀")).toBeInTheDocument();
    expect(screen.getByText("统计各城市复购客户数")).toBeInTheDocument();
  });

  it("supports zero-SQL benchmark checkup, plain-Chinese refine, verify, eval diff, and metric promotion", async () => {
    const benchmarks: Array<Record<string, unknown>> = [
      {
        id: "bm-1",
        datasourceId: "ds-1",
        question: "各渠道成交总额是多少？",
        referenceSql: "SELECT channel, SUM(amount_cents) AS total FROM orders GROUP BY channel LIMIT 50",
        explanation: "按渠道汇总原始订单金额。",
        category: "summary",
        ordered: false,
        status: "draft",
        source: "checkup_ai",
        sourceRunId: null,
        sourceExampleId: null,
        tables: ["orders"],
        lastPreview: {
          columns: ["channel", "total"],
          rows: [["app", 120000]],
          rowCount: 1,
          truncated: false,
          executedAt: 1_760_000_000_000,
        },
        lastEvalStatus: null,
        lastEvalAt: null,
        verifiedBy: null,
        verifiedAt: null,
        createdBy: "u-admin",
        createdAt: 1_760_000_000_000,
        updatedAt: 1_760_000_000_000,
      },
    ];
    const evalRuns: Array<Record<string, unknown>> = [];
    const evalResultsByRun: Record<string, Array<Record<string, unknown>>> = {};

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/auth/me") return jsonResponse({ user: admin, permissions: [], roles: [] });
      if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
      if (url === "/api/admin/datasources/ds-1/semantic" && method === "GET") {
        return jsonResponse({
          datasource: { id: "ds-1", name: "电商主库", type: "mysql" },
          metrics: [],
          relations: [],
          examples: [],
          tables: [{ name: "orders", comment: "订单表", columns: ["id", "channel", "amount_cents"] }],
        });
      }
      if (url.startsWith("/api/admin/datasources/ds-1/health?") && method === "GET") {
        const verified = benchmarks.filter((b) => b.status === "verified").length;
        const draft = benchmarks.filter((b) => b.status === "draft").length;
        return jsonResponse(
          makeHealthOverview({
            benchmarks: { total: benchmarks.length, draft, verified, drifted: 0, archived: 0 },
            latestEvalRun: evalRuns[0] ?? null,
            latestCompletedEvalRun: evalRuns[0] ?? null,
            semanticStaleSinceLastEval: Boolean(evalRuns[0]),
          }),
        );
      }
      if (url.startsWith("/api/admin/datasources/ds-1/health/benchmarks?") && method === "GET") {
        return jsonResponse({ items: benchmarks });
      }
      if (url === "/api/admin/datasources/ds-1/health/benchmarks/bm-1/refine" && method === "POST") {
        benchmarks[0] = {
          ...benchmarks[0]!,
          referenceSql:
            "SELECT channel, SUM(amount_cents / 100) AS gmv_yuan FROM orders WHERE is_test = 0 GROUP BY channel LIMIT 50",
          explanation: "按渠道汇总非测试订单金额（换算为元）。",
          lastPreview: {
            columns: ["channel", "gmv_yuan"],
            rows: [["app", 1200]],
            rowCount: 1,
            truncated: false,
            executedAt: 1_760_000_005_000,
          },
        };
        return jsonResponse({
          benchmark: benchmarks[0],
          preview: benchmarks[0]!.lastPreview,
        });
      }
      if (url === "/api/admin/datasources/ds-1/health/benchmarks/bm-1/verify" && method === "POST") {
        benchmarks[0] = { ...benchmarks[0]!, status: "verified" };
        return jsonResponse({ benchmark: benchmarks[0] });
      }
      if (url === "/api/admin/datasources/ds-1/health/eval-runs" && method === "GET") {
        return jsonResponse({ items: evalRuns });
      }
      if (url === "/api/admin/datasources/ds-1/health/eval-runs" && method === "POST") {
        const run = {
          id: "er-1",
          datasourceId: "ds-1",
          trigger: "manual",
          status: "completed",
          modelId: "test::model",
          semanticRevisionHash: "h1",
          totalCases: 1,
          verifiedCases: 1,
          passedCases: 0,
          failedCases: 1,
          driftedCases: 0,
          passRate: 0,
          improvedCount: 0,
          regressedCount: 1,
          durationMs: 20,
          error: null,
          createdBy: "u-admin",
          startedAt: 1_760_000_010_000,
          finishedAt: 1_760_000_010_020,
        };
        evalRuns.unshift(run);
        evalResultsByRun["er-1"] = [
          {
            id: "res-1",
            evalRunId: "er-1",
            benchmarkId: "bm-1",
            question: "各渠道成交总额是多少？",
            referenceSql: String(benchmarks[0]!.referenceSql),
            generatedSql: "SELECT channel, SUM(amount_cents) FROM orders GROUP BY channel LIMIT 50",
            status: "failed",
            failureReason: "mismatch",
            errorMessage: "sorted rows differ",
            diff: { reason: "value_mismatch", detail: "sorted rows differ" },
            prevStatus: "passed",
            durationMs: 20,
            createdAt: 1_760_000_010_015,
          },
        ];
        return jsonResponse({ evalRun: run }, 202);
      }
      if (url === "/api/admin/datasources/ds-1/health/eval-runs/er-1" && method === "GET") {
        return jsonResponse({
          evalRun: evalRuns[0],
          results: evalResultsByRun["er-1"],
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const browser = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin/datasources/ds-1/semantic"]}>
          <Routes>
            <Route
              path="/admin/datasources/:datasourceId/semantic"
              element={<DatasourceSemanticPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("数据就绪度体检")).toBeInTheDocument();
    expect(screen.getByText("76")).toBeInTheDocument();

    await browser.click(screen.getByRole("tab", { name: /健康与金标/ }));
    expect(await screen.findByText("各渠道成交总额是多少？")).toBeInTheDocument();
    expect(screen.getByText("120000")).toBeInTheDocument();

    // Plain-Chinese refinement updates preview numbers without editing SQL.
    await browser.click(screen.getByRole("button", { name: "大白话纠偏" }));
    await browser.type(
      await screen.findByLabelText("纠偏要求 *"),
      "金额单位是分要除以 100，并且排除测试单",
    );
    await browser.click(screen.getByRole("button", { name: "AI 修正并刷新数字" }));

    expect(await screen.findByText("1200")).toBeInTheDocument();
    expect(screen.getByText("按渠道汇总非测试订单金额（换算为元）。")).toBeInTheDocument();

    // Verify draft -> verified, then run online regression eval.
    await browser.click(screen.getByRole("button", { name: "确认转正为金标" }));
    await waitFor(() => expect(screen.getAllByText("已核验金标")).toHaveLength(2));

    await browser.click(screen.getByRole("button", { name: "立即回归评测" }));
    expect(await screen.findByText("新退化")).toBeInTheDocument();
    expect(screen.getByText("sorted rows differ")).toBeInTheDocument();

    // One-click flywheel promotion from failed eval case opens metric editor prefilled.
    const promoteMetricButtons = screen.getAllByRole("button", { name: "沉淀为指标" });
    await browser.click(promoteMetricButtons[promoteMetricButtons.length - 1]!);
    expect(await screen.findByText("新建指标口径")).toBeInTheDocument();
  });

  it("refreshes top health banner automatically when an eval run transitions from running to completed", async () => {
    let evalPollCount = 0;
    const prevRun = {
      id: "er-prev",
      datasourceId: "ds-1",
      trigger: "manual",
      status: "completed",
      modelId: "test::model",
      semanticRevisionHash: "h0",
      totalCases: 6,
      verifiedCases: 6,
      passedCases: 1,
      failedCases: 5,
      driftedCases: 0,
      passRate: 1 / 6,
      improvedCount: 0,
      regressedCount: 0,
      durationMs: 1000,
      error: null,
      createdBy: "u-admin",
      startedAt: 1_760_000_000_000,
      finishedAt: 1_760_000_001_000,
    };
    const runningRun = {
      id: "er-next",
      datasourceId: "ds-1",
      trigger: "manual",
      status: "running",
      modelId: "test::model",
      semanticRevisionHash: "h1",
      totalCases: 4,
      verifiedCases: 4,
      passedCases: 0,
      failedCases: 0,
      driftedCases: 0,
      passRate: null,
      improvedCount: 0,
      regressedCount: 0,
      durationMs: null,
      error: null,
      createdBy: "u-admin",
      startedAt: 1_760_000_100_000,
      finishedAt: null,
    };
    const completedRun = {
      ...runningRun,
      status: "completed",
      passedCases: 2,
      failedCases: 2,
      passRate: 0.5,
      improvedCount: 1,
      durationMs: 2000,
      finishedAt: 1_760_000_102_000,
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/auth/me") return jsonResponse({ user: admin, permissions: [], roles: [] });
      if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
      if (url === "/api/admin/datasources/ds-1/semantic" && method === "GET") {
        return jsonResponse({
          datasource: { id: "ds-1", name: "电商主库", type: "mysql" },
          metrics: [],
          relations: [],
          examples: [],
          tables: [],
        });
      }
      if (url.startsWith("/api/admin/datasources/ds-1/health?") && method === "GET") {
        evalPollCount += 1;
        const done = evalPollCount >= 2;
        return jsonResponse(
          makeHealthOverview({
            benchmarks: { total: 4, draft: 0, verified: 4, drifted: 0, archived: 0 },
            latestEvalRun: done ? completedRun : runningRun,
            latestCompletedEvalRun: done ? completedRun : prevRun,
            previousCompletedEvalRun: done ? prevRun : null,
          }),
        );
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin/datasources/ds-1/semantic"]}>
          <Routes>
            <Route
              path="/admin/datasources/:datasourceId/semantic"
              element={<DatasourceSemanticPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("17%")).toBeInTheDocument();
    expect(screen.getByText("评测中…")).toBeInTheDocument();

    await waitFor(
      () => {
        expect(screen.getByText("50%")).toBeInTheDocument();
        expect(screen.getByText("(2/4)")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "立即回归" })).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
  });

  it("requires manual start, aborts mid-flight on tab switch, bounds large table lists with search, and caches per tab", async () => {
    const metrics: Array<Record<string, unknown>> = [];
    const assistKindsCalled: string[] = [];
    let firstCommentsAttempt = true;
    let abortedFirstSignal = false;
    const extraTables = Array.from({ length: 24 }, (_, idx) => ({
      name: `table_${String(idx + 2).padStart(2, "0")}`,
      comment: `业务表 ${idx + 2}`,
      columns: ["id"],
    }));

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/auth/me") return jsonResponse({ user: admin, permissions: [], roles: [] });
      if (url === "/api/notifications") return jsonResponse({ notifications: [], unread: 0 });
      if (url === "/api/admin/datasources/ds-1/semantic" && method === "GET") {
        return jsonResponse({
          datasource: { id: "ds-1", name: "电商主库", type: "mysql" },
          metrics,
          relations: [],
          examples: [],
          tables: [
            { name: "orders", comment: "订单表", columns: ["id", "order_status", "pay_amount"] },
            ...extraTables,
          ],
        });
      }
      if (url.startsWith("/api/admin/datasources/ds-1/health?") && method === "GET") {
        return jsonResponse(
          makeHealthOverview({
            readiness: {
              score: 57,
              grade: "fair",
              schemaAvailable: true,
              schemaStale: false,
              tableCount: 25,
              columnCount: 100,
              priorityTables: [
                {
                  name: "orders",
                  comment: "订单表",
                  rowEstimate: 50000,
                  totalColumns: 8,
                  missingComments: 5,
                  codedWithoutComment: 2,
                },
              ],
              dimensions: [
                { key: "readability", label: "Schema 可读性", score: 58, weight: 0.35, summary: "列注释 5/10" },
                { key: "relations", label: "关联清晰度", score: 100, weight: 0.25, summary: "2/2" },
                { key: "ambiguity", label: "口径清晰度", score: 25, weight: 0.2, summary: "2 编码缺注释" },
                { key: "coverage", label: "知识与金标覆盖", score: 35, weight: 0.2, summary: "指标 0" },
              ],
              issues: [
                {
                  severity: "high",
                  category: "readability",
                  title: "字段注释覆盖率 50%（5/10）",
                  detail: "部分字段缺少注释",
                  affectedTables: ["orders"],
                  suggestedAction: "ai_comments",
                },
                {
                  severity: "high",
                  category: "ambiguity",
                  title: "1 张表存在无注释编码/状态字段",
                  detail: "缺少枚举说明",
                  affectedTables: ["orders"],
                  suggestedAction: "ai_enum_audit",
                },
              ],
            },
          }),
        );
      }
      if (url.startsWith("/api/admin/datasources/ds-1/health/benchmarks?") && method === "GET") {
        return jsonResponse({ items: [] });
      }
      if (url === "/api/admin/datasources/ds-1/health/eval-runs" && method === "GET") {
        return jsonResponse({ items: [] });
      }
      if (url === "/api/admin/datasources/ds-1/health/assist" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { kind?: string };
        const kind = body.kind ?? "comments";
        assistKindsCalled.push(kind);
        if (kind === "comments" && firstCommentsAttempt) {
          firstCommentsAttempt = false;
          return await new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal?.aborted) {
              abortedFirstSignal = true;
              reject(new DOMException("Aborted", "AbortError"));
              return;
            }
            signal?.addEventListener("abort", () => {
              abortedFirstSignal = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        if (kind === "enum_audit") {
          return jsonResponse({
            kind: "enum_audit",
            analyzedTables: ["orders"],
            summary: "orders.order_status 注释与真实采样值冲突。",
            priorityNotes: ["核实 order_status=10/50 枚举含义"],
            commentMismatches: [
              {
                table: "orders",
                column: "order_status",
                currentComment: "1=已支付",
                observedValues: ["10 (200)", "50 (20)"],
                issue: "注释写 1=已支付，但库中实际值为 10/50",
                suggestion: "更新枚举注释为实际状态码",
              },
            ],
            tableSuggestions: [],
            columnSuggestions: [],
            metricDrafts: [],
            relationDrafts: [],
            combinedDdl: null,
          });
        }
        if (kind === "metrics") {
          return jsonResponse({
            kind: "metrics",
            analyzedTables: ["orders"],
            summary: "建议优先固化有效成交额核心指标。",
            priorityNotes: ["基于订单状态过滤取消单 50"],
            commentMismatches: [],
            tableSuggestions: [],
            columnSuggestions: [],
            metricDrafts: [
              {
                name: "有效成交额",
                synonyms: ["GMV"],
                description: "剔除取消单(50)",
                sqlExpression: "SUM(orders.pay_amount)",
                tableName: "orders",
                defaultFilters: ["orders.order_status <> 50"],
                timeColumn: "orders.pay_time",
                unit: "元",
                reason: "统一有效订单口径",
              },
            ],
            relationDrafts: [],
            combinedDdl: null,
          });
        }
        return jsonResponse({
          kind: "comments",
          analyzedTables: ["orders"],
          summary: "orders.pay_amount 缺少注释与单位说明。",
          priorityNotes: ["建议先补充 pay_amount 注释"],
          commentMismatches: [],
          tableSuggestions: [],
          columnSuggestions: [
            {
              table: "orders",
              column: "pay_amount",
              columnType: "decimal(10,2)",
              currentComment: null,
              suggestedComment: "订单实付金额（元）",
              observedSample: ["199.00"],
              reason: "缺失单位注释",
              ddl: "ALTER TABLE `orders` MODIFY COLUMN `pay_amount` decimal(10,2) NOT NULL COMMENT '订单实付金额（元）';",
            },
          ],
          metricDrafts: [],
          relationDrafts: [],
          combinedDdl:
            "ALTER TABLE `orders` MODIFY COLUMN `pay_amount` decimal(10,2) NOT NULL COMMENT '订单实付金额（元）';",
        });
      }
      if (url === "/api/admin/datasources/ds-1/semantic/metrics" && method === "POST") {
        const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const created = {
          id: "m-assist-1",
          datasourceId: "ds-1",
          ...payload,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        };
        metrics.push(created);
        return jsonResponse({ metric: created }, 201);
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const browser = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin/datasources/ds-1/semantic"]}>
          <Routes>
            <Route
              path="/admin/datasources/:datasourceId/semantic"
              element={<DatasourceSemanticPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText(/指标与语义层 · 电商主库/);
    await browser.click(screen.getByRole("tab", { name: /健康与金标/ }));

    expect(await screen.findByRole("button", { name: "AI 辅助完善" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "AI 辅助补注释" })).not.toBeInTheDocument();

    // 1. Opening the dialog stays idle and does not auto-request /health/assist
    await browser.click(screen.getByRole("button", { name: "AI 辅助完善" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "开始诊断" })).toBeInTheDocument();
    expect(assistKindsCalled).toEqual([]);

    // 2. Large schema (25 tables) caps default display to 8 and supports search
    expect(within(dialog).getByText(/仅展示前 8 张优先表，其余 17 张请通过上方搜索筛选/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "table_25" })).not.toBeInTheDocument();
    await browser.type(within(dialog).getByLabelText("筛选诊断表"), "table_25");
    expect(await within(dialog).findByRole("button", { name: "table_25" })).toBeInTheDocument();
    await browser.click(within(dialog).getByLabelText("清空筛选"));

    // 3. Start diagnosis on comments, then switch tab mid-flight -> aborts first request cleanly
    await browser.click(within(dialog).getByRole("button", { name: "开始诊断" }));
    expect(await within(dialog).findByRole("button", { name: "中止诊断" })).toBeInTheDocument();
    await browser.click(within(dialog).getByRole("button", { name: "核查枚举与注释" }));
    await waitFor(() => expect(abortedFirstSignal).toBe(true));
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "开始诊断" })).toBeInTheDocument();

    // 4. Diagnose enum_audit, then comments, then metrics, adopt metric, and reuse cached comments
    await browser.click(within(dialog).getByRole("button", { name: "开始诊断" }));
    expect(
      await within(dialog).findByText(/注释写 1=已支付，但库中实际值为 10\/50/),
    ).toBeInTheDocument();

    await browser.click(within(dialog).getByRole("button", { name: "补全表/列注释" }));
    await browser.click(within(dialog).getByRole("button", { name: "开始诊断" }));
    expect(
      await within(dialog).findByText(/ALTER TABLE `orders` MODIFY COLUMN `pay_amount`/),
    ).toBeInTheDocument();

    await browser.click(within(dialog).getByRole("button", { name: "推荐指标口径" }));
    expect(within(dialog).getByRole("button", { name: "开始诊断" })).toBeInTheDocument();
    await browser.click(within(dialog).getByRole("button", { name: "开始诊断" }));
    expect(await within(dialog).findByText("有效成交额")).toBeInTheDocument();
    await browser.click(within(dialog).getByRole("button", { name: "一键采纳" }));
    expect(await within(dialog).findByRole("button", { name: "已采纳" })).toBeInTheDocument();
    expect(metrics).toHaveLength(1);

    // Switching back to cached comments tab shows 重新诊断 without firing another POST
    const callsBeforeSwitchBack = [...assistKindsCalled];
    await browser.click(within(dialog).getByRole("button", { name: "补全表/列注释" }));
    expect(
      await within(dialog).findByText(/ALTER TABLE `orders` MODIFY COLUMN `pay_amount`/),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "重新诊断" })).toBeInTheDocument();
    expect(assistKindsCalled).toEqual(callsBeforeSwitchBack);
  });
});
