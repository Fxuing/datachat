import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { ChatResult, ChatSql } from "../../lib/api";
import type { QueryPair } from "../../lib/pair-queries";
import { TurnTrace } from "./TurnTrace";
import type { TurnTool } from "./turn-trace-model";

const sql: ChatSql = {
  sql: "SELECT id, name FROM users LIMIT 10",
  auditId: "audit-1",
  status: "ok",
};

const result: ChatResult = {
  artifactId: "artifact-1",
  columns: [
    { name: "id", type: "number" },
    { name: "name", type: "string" },
  ],
  rows: [[1, "Ada"]],
  rowCount: 1,
  truncated: false,
  sql: sql.sql,
};

const queries: QueryPair<ChatResult>[] = [{ sql, result }];

const tools: TurnTool[] = [
  {
    toolCallId: "tool-1",
    name: "db_schema",
    status: "ok",
    args: { table: "users" },
    durationMs: 420,
    summary: "1 张表 · 2 个字段",
  },
  {
    toolCallId: "tool-2",
    name: "db_query",
    status: "ok",
    durationMs: 1_200,
    summary: "查询完成",
  },
];

function expandedNames() {
  return screen.getAllByTestId("trace-line").map((line) => line.textContent ?? "");
}

function lineTitles() {
  return screen
    .getAllByTestId("trace-line")
    .map((line) => line.querySelector("button")?.textContent ?? "");
}

describe("TurnTrace", () => {
  it("folds a settled turn into one summary line", async () => {
    const user = userEvent.setup();
    render(<TurnTrace status="ok" thinking="先看表结构" tools={tools} queries={queries} durationMs={23_000} />);

    const summary = screen.getByRole("button", { name: /本轮完成 3 步/ });
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(summary).toHaveTextContent("23s");
    expect(screen.queryByText("读取表结构")).not.toBeInTheDocument();

    await user.click(summary);
    expect(screen.getByText("读取表结构")).toBeInTheDocument();
  });

  it("carries the token count on the summary line", () => {
    render(
      <TurnTrace
        status="ok"
        tools={tools}
        durationMs={23_000}
        usage={{ input: 20_000, output: 6_800, cacheRead: 0, cacheWrite: 0 }}
      />,
    );

    expect(screen.getByRole("button", { name: /本轮完成/ })).toHaveTextContent(
      "2 步 · 23s · 26.8k tokens",
    );
  });

  it("shows the memories behind the answer", async () => {
    const user = userEvent.setup();
    render(
      <TurnTrace
        status="ok"
        tools={tools}
        memories={[
          {
            id: "mem-1",
            kind: "preference",
            content: "报表默认按渠道拆分",
            core: true,
            scope: "全局",
          },
          {
            id: "mem-2",
            kind: "fact",
            content: "只统计已支付订单",
            core: false,
            scope: "数据源 订单库",
          },
        ]}
      />,
    );

    // The badge sits on the collapsed line, so a reader never has to open it.
    const summary = screen.getByRole("button", { name: /本轮完成/ });
    expect(summary).toHaveTextContent("记忆 2");
    // Memories are context, not steps.
    expect(summary).toHaveTextContent("2 步");

    await user.click(summary);
    expect(screen.getByText("记忆 · 2 条")).toBeInTheDocument();
    expect(screen.getByText("偏好、事实")).toBeInTheDocument();
    expect(screen.queryByText("报表默认按渠道拆分")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /记忆 · 2 条/ }));
    expect(screen.getByText("报表默认按渠道拆分")).toBeInTheDocument();
    expect(screen.getByText("只统计已支付订单")).toBeInTheDocument();

    // Hovering the truncated row shows the rest of the memory, not a native title.
    const row = screen.getByText("报表默认按渠道拆分");
    expect(row).not.toHaveAttribute("title");
    await user.hover(row);
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("报表默认按渠道拆分");
    expect(tip).toHaveTextContent("全局");
  });

  it("keeps thinking first, then tools and queries in execution order", async () => {
    const user = userEvent.setup();
    render(<TurnTrace status="ok" thinking="先看表结构" tools={tools} queries={queries} />);

    await user.click(screen.getByRole("button", { name: /本轮完成/ }));

    // Reasoning rows carry the model's own words, not a "思考" label.
    expect(expandedNames()[0]).toContain("先看表结构");
    expect(expandedNames()[0]).not.toContain("思考");
    expect(expandedNames().slice(1)).toEqual([
      expect.stringContaining("读取表结构"),
      expect.stringContaining("执行查询"),
    ]);
  });

  it("puts the SQL next to the rows it produced", async () => {
    const user = userEvent.setup();
    render(<TurnTrace status="ok" queries={queries} />);

    await user.click(screen.getByRole("button", { name: /本轮完成/ }));
    expect(screen.getByText("1 行")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /执行查询/ }));

    expect(screen.getByText(/SELECT id, name/)).toBeInTheDocument();
    expect(screen.getByText("1 行 · 2 列")).toBeInTheDocument();
  });

  it("keeps an in-flight query on the trace before its SQL is recorded", () => {
    render(
      <TurnTrace
        status="running"
        tools={[{ toolCallId: "tool-2", name: "db_query", status: "running" }]}
      />,
    );

    expect(screen.getByRole("button", { name: /本轮执行中 1 步/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("执行查询")).toBeInTheDocument();
  });

  it("opens a failed run and names the tool that broke", () => {
    render(
      <TurnTrace
        status="error"
        tools={[
          {
            toolCallId: "tool-3",
            name: "make_chart",
            status: "error",
            summary: "ECharts 渲染失败",
          },
        ]}
      />,
    );

    expect(screen.getByRole("button", { name: /本轮失败/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("生成图表失败")).toBeInTheDocument();
    expect(screen.getByText("ECharts 渲染失败")).toBeInTheDocument();
  });

  it("marks a rejected query without inventing a result", async () => {
    const user = userEvent.setup();
    render(
      <TurnTrace
        status="ok"
        queries={[{ sql: { sql: "DROP TABLE users", auditId: "audit-2", status: "rejected" } }]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /本轮完成/ }));
    expect(screen.getByText("查询被拒绝")).toBeInTheDocument();
    expect(screen.queryByText("查询结果")).not.toBeInTheDocument();
  });

  it("opens the live thought so its newest line stays visible", () => {
    render(<TurnTrace status="running" thinking="先确认表结构" />);

    expect(screen.getByRole("button", { name: /本轮执行中 1 步/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const row = screen.getAllByTestId("trace-line")[0]!;
    expect(within(row).getByRole("button")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("turn-thinking")).toHaveTextContent("先确认表结构");
    expect(screen.queryByText("思考中")).not.toBeInTheDocument();
  });

  it("folds a thought stretch once the next one starts", () => {
    const { rerender } = render(
      <TurnTrace status="running" thinkingSegments={["第一段推理。"]} />,
    );

    const first = screen.getAllByTestId("trace-line")[0]!;
    expect(within(first).getByRole("button")).toHaveAttribute("aria-expanded", "true");

    rerender(
      <TurnTrace status="running" thinkingSegments={["第一段推理。", "第二段推理。"]} />,
    );
    const rows = screen.getAllByTestId("trace-line");
    expect(within(rows[0]!).getByRole("button")).toHaveAttribute("aria-expanded", "false");
    expect(within(rows[1]!).getByRole("button")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("turn-thinking")).toHaveTextContent("第二段推理。");
  });

  it("summarises each reasoning stretch on its own row", async () => {
    const user = userEvent.setup();
    render(
      <TurnTrace
        status="ok"
        thinkingSegments={[
          "好的，用户想看 10 月份的数据。先确认 orders 表和 channels 表的关联字段，再看订单量按渠道怎么分布，最后给出环比结论。",
          "看到 orders 上只有 channel_id。",
        ]}
        tools={tools}
      />,
    );

    await user.click(screen.getByRole("button", { name: /本轮完成/ }));

    // Collapsed rows read as a narrative: 摘要 → 步骤 → 摘要 → 步骤, and each
    // row carries as much of its stretch as the line can hold.
    expect(screen.getByText((content) => content.startsWith("好的，用户想看 10 月份的数据。"))).toBeInTheDocument();
    expect(screen.getByText("看到 orders 上只有 channel_id。")).toBeInTheDocument();
    expect(screen.queryByText(/105 字/)).not.toBeInTheDocument();
  });

  it("opens a finished stretch at its first line", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TurnTrace status="ok" thinking="第一段推理。" />);
    await user.click(screen.getByRole("button", { name: /本轮完成/ }));
    await user.click(screen.getByRole("button", { name: /第一段推理/ }));

    const detail = screen.getByTestId("turn-thinking");
    Object.defineProperty(detail, "scrollHeight", { value: 900, configurable: true });

    rerender(<TurnTrace status="ok" thinking="第一段推理。\n\n第二段推理，长到装不下。" />);

    expect(detail.scrollTop).toBe(0);
  });

  it("follows the bottom only while the stretch is still being written", () => {
    const { rerender } = render(<TurnTrace status="running" thinking="先看表结构" />);

    const detail = screen.getByTestId("turn-thinking");
    Object.defineProperty(detail, "scrollHeight", { value: 900, configurable: true });

    rerender(<TurnTrace status="running" thinking="先看表结构，再核对字段口径。" />);

    expect(detail.scrollTop).toBe(900);

    rerender(<TurnTrace status="ok" thinking="先看表结构，再核对字段口径。" />);
    expect(screen.queryByTestId("turn-thinking")).not.toBeInTheDocument();
  });

  it("lets the row fill its width instead of stopping at the first sentence", async () => {
    const user = userEvent.setup();
    // No character budget on our side: the line is `truncate`, so the browser
    // cuts it exactly at the edge of whatever room the layout gives it.
    const long =
      "用户在问一个非常具体的问题而且这段话一直不停地说下去没有任何标点符号让人无法判断重点在哪里" +
      "只能靠长度硬切一刀并且加上省略号收尾才好放进这一行";
    render(<TurnTrace status="ok" thinking={long} />);
    await user.click(screen.getByRole("button", { name: /本轮完成/ }));

    const row = screen.getByText(long);
    expect(row).toHaveClass("truncate");
  });

  it("alternates reasoning and execution as the run works", () => {
    render(
      <TurnTrace
        status="running"
        thinkingSegments={["先确认表结构", "表里没有 channel 字段，换成渠道维度"]}
        tools={tools}
      />,
    );

    // 思考原文 → 读取表结构 → 正在写的那段：the second stretch is still arriving.
    const lines = expandedNames();
    expect(lines[0]).toContain("先确认表结构");
    expect(lines[1]).toContain("读取表结构");
    expect(lines[2]).toContain("表里没有 channel 字段，换成渠道维度");
    expect(expandedNames()[2]).toContain("换成渠道维度");

    // Finished stretches fold; only the one still being written stays open.
    const rows = screen.getAllByTestId("trace-line");
    expect(within(rows[0]!).getByRole("button")).toHaveAttribute("aria-expanded", "false");
    expect(within(rows[2]!).getByRole("button")).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps the reasoning folded and unchanged when the run ends", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TurnTrace
        status="running"
        thinkingSegments={["先确认表结构", "再统计渠道"]}
        tools={tools}
      />,
    );

    const lines = lineTitles();
    expect(lines[0]).toContain("先确认表结构");
    expect(lines[2]).toContain("再统计渠道");

    rerender(
      <TurnTrace status="ok" thinkingSegments={["先确认表结构", "再统计渠道"]} tools={tools} />,
    );
    // The turn folds to one line, and reopening gives back the same three rows:
    // the reasoning never reorganises itself under the reader.
    expect(screen.queryAllByTestId("trace-line")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /本轮完成/ }));
    expect(lineTitles()).toEqual(lines);
  });

  it("links a finished report line to the report", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <TurnTrace
          status="ok"
          tools={[
            {
              toolCallId: "tool-4",
              name: "create_report",
              status: "ok",
              summary: "月度经营报告",
              url: "/reports/abc",
            },
          ]}
        />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: /本轮完成/ }));
    await user.click(screen.getByRole("button", { name: /生成报告/ }));
    expect(screen.getByRole("link", { name: /查看报告/ })).toHaveAttribute("href", "/reports/abc");
  });

  it("does not make a step expandable when it has no detail", async () => {
    const user = userEvent.setup();
    render(
      <TurnTrace
        status="ok"
        tools={[{ toolCallId: "tool-5", name: "db_schema", status: "ok", args: {} }]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /本轮完成/ }));
    expect(screen.getByText("读取表结构")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /读取表结构/ })).not.toBeInTheDocument();
  });

  it("renders nothing for a turn that has no process to show", () => {
    const { container } = render(<TurnTrace status="ok" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("labels a stopped run separately", () => {
    render(<TurnTrace status="aborted" thinking="先确认表结构" />);
    expect(screen.getByRole("button", { name: /本轮已停止/ })).toBeInTheDocument();
  });

  it("renders CodeAnalysisCard for python_analyze and run_skill_script with code, summary, output table, and charts", async () => {
    const user = userEvent.setup();
    render(
      <TurnTrace
        status="ok"
        tools={[
          {
            toolCallId: "py-1",
            name: "python_analyze",
            status: "ok",
            durationMs: 120,
          },
          {
            toolCallId: "sk-1",
            name: "run_skill_script",
            status: "error",
            durationMs: 45,
          },
        ]}
        codeAnalyses={[
          {
            toolCallId: "py-1",
            mode: "python",
            title: "相关性回归",
            code: "import scipy.stats as st\nprint('r2=0.88')",
            inputArtifactIds: ["in-1"],
            status: "ok",
            durationMs: 120,
            stdout: "r2=0.88",
            summary: { r2: 0.88 },
            resultArtifactId: "derived-res-1",
            imageArtifactIds: ["img-1"],
          },
          {
            toolCallId: "sk-1",
            mode: "skill_script",
            skill: "demo-stats",
            script: "scripts/stats.py",
            inputArtifactIds: [],
            status: "timeout",
            durationMs: 45,
            error: "脚本执行超时",
          },
        ]}
        results={[
          {
            artifactId: "derived-res-1",
            columns: [{ name: "r2", type: "number" }],
            rows: [[0.88]],
            rowCount: 1,
            truncated: false,
          },
        ]}
        images={[{ artifactId: "img-1", title: "拟合散点图" }]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /本轮完成/ }));
    expect(screen.getByText("执行代码分析")).toBeInTheDocument();
    expect(screen.getByText("技能脚本超时")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /执行代码分析/ }));
    expect(screen.getByText(/import scipy\.stats as st/)).toBeInTheDocument();
    expect(screen.getByText("r2=0.88")).toBeInTheDocument();
    expect(screen.getByText("拟合散点图")).toBeInTheDocument();
    expect(screen.getByText("1 行 · 1 列")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /技能脚本超时/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("脚本执行超时")).toBeInTheDocument();
  });

  it("shows recalled semantic layer context and highlights metrics adopted by executed SQL", async () => {
    const user = userEvent.setup();
    const orderSql: ChatSql = {
      sql: "SELECT DATE(o.pay_time) AS dt, SUM(o.pay_amount) AS gmv FROM orders o JOIN merchant m ON o.merchant_id = m.id WHERE o.order_status <> 50 GROUP BY DATE(o.pay_time) LIMIT 30",
      auditId: "audit-sem-1",
      status: "ok",
    };
    render(
      <TurnTrace
        status="ok"
        tools={tools}
        queries={[{ sql: orderSql, result }]}
        semantic={{
          metrics: [
            {
              id: "m-1",
              name: "有效成交额",
              tableName: "orders",
              sqlExpression: "SUM(orders.pay_amount)",
              defaultFilters: ["orders.order_status <> 50"],
              timeColumn: "orders.pay_time",
              unit: "元",
            },
            {
              id: "m-2",
              name: "退款金额",
              tableName: "after_sale",
              sqlExpression: "SUM(after_sale.refund_amount)",
              defaultFilters: [],
              timeColumn: null,
              unit: "元",
            },
          ],
          relations: [
            {
              id: "r-1",
              leftTable: "orders",
              leftColumn: "merchant_id",
              rightTable: "merchant",
              rightColumn: "id",
              joinType: "left",
            },
          ],
          examples: [
            { id: "ex-1", question: "近 30 天各店铺成交额趋势", tables: ["orders", "merchant"] },
          ],
        }}
      />,
    );

    const summary = screen.getByRole("button", { name: /本轮完成/ });
    expect(summary).toHaveTextContent("指标：有效成交额");

    await user.click(summary);
    const semButton = screen.getByRole("button", { name: /语义口径 · 已采纳 1\/2 指标/ });
    expect(semButton).toBeInTheDocument();

    await user.click(semButton);
    expect(screen.getByText(/已采纳（公式·默认过滤·时间列）/)).toBeInTheDocument();
    expect(screen.getByText("已使用")).toBeInTheDocument();
    expect(screen.getByText("近 30 天各店铺成交额趋势")).toBeInTheDocument();
    // Un-adopted candidate metrics are folded by default when at least one metric was adopted
    expect(screen.queryByText("退款金额")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "查看其他 1 个候选参考指标" }));
    expect(screen.getByText("退款金额")).toBeInTheDocument();
    expect(screen.getByText("候选参考")).toBeInTheDocument();
  });
});
