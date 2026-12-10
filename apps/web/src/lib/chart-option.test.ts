import { describe, expect, it, vi } from "vitest";
import { init, use as setupECharts } from "echarts/core";
import { BarChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { LabelLayout } from "echarts/features";
import { SVGRenderer } from "echarts/renderers";
import {
  availableChartModes,
  detectChartBaseMode,
  extractChartTable,
  normalizeChartOption,
  transformChartOption,
} from "./chart-option";

describe("normalizeChartOption", () => {
  it("sorts category dates and formats ISO labels", () => {
    const option = normalizeChartOption({
      title: { text: "月度走势" },
      xAxis: { type: "category", data: ["2026-08", "2026-05", "2026-07"] },
      yAxis: { type: "value", name: "cnt" },
      series: [{ type: "line", name: "数量", data: [30, 20, 25] }],
    });

    expect(option?.title).toBeUndefined();
    expect((option?.xAxis as { data: string[] }).data).toEqual([
      "2026-05",
      "2026-07",
      "2026-08",
    ]);
    expect((option?.series as { data: number[] }[])[0]?.data).toEqual([20, 25, 30]);
    expect((option?.yAxis as { name: string }).name).toBe("");
    const label = (option?.xAxis as { axisLabel: { formatter: (v: string) => string } })
      .axisLabel;
    expect(label.formatter("2026-08")).toBe("8月");
  });

  it("drops the legend for a single series and keeps it for several", () => {
    const single = normalizeChartOption({
      legend: { show: true },
      series: [{ type: "bar", data: [1] }],
    });
    expect(single?.legend).toBeUndefined();

    const multi = normalizeChartOption({
      series: [{ type: "bar", data: [1] }, { type: "bar", data: [2] }],
    });
    expect((multi?.legend as { top: number }).top).toBe(4);
  });

  it("places historical pie chart legends at the bottom with scroll and label overlap guards", () => {
    const normalized = normalizeChartOption({
      legend: { top: 0 },
      series: [
        {
          type: "pie",
          radius: ["40%", "70%"],
          data: [
            { name: "wechat", value: 42 },
            { name: "alipay", value: 35 },
          ],
        },
      ],
    });

    const legend = normalized?.legend as Record<string, unknown>;
    expect(legend.top).toBeUndefined();
    expect(legend).toMatchObject({
      type: "scroll",
      bottom: 0,
      left: "center",
    });
    expect((normalized?.series as Record<string, unknown>[])[0]).toMatchObject({
      type: "pie",
      radius: ["36%", "60%"],
      center: ["50%", "44%"],
      avoidLabelOverlap: true,
      label: { overflow: "truncate" },
      labelLine: { length: 10, length2: 10 },
      labelLayout: { hideOverlap: true },
    });
  });

  it("normalizes legacy Cartesian options to ECharts 6 outerBounds, centers xAxis name, and truncates long category labels idempotently", () => {
    const legacy = {
      color: ["#4E79A7", "#F28E2B"],
      tooltip: { trigger: "axis" },
      legend: { top: 0, type: "scroll" },
      grid: { left: 48, right: 24, top: 56, bottom: 48, containLabel: true },
      xAxis: {
        type: "category",
        name: "客户名称",
        data: Array.from({ length: 15 }, (_, i) => `上海浦东高新科技有限集团公司第${i + 1}分公司`),
        axisLabel: { rotate: 30 },
      },
      yAxis: { type: "value", name: "合同金额（万元）" },
      series: [
        { name: "2025年", type: "bar", data: Array.from({ length: 15 }, (_, i) => (i + 1) * 100) },
        { name: "2026年", type: "bar", data: Array.from({ length: 15 }, (_, i) => (i + 1) * 120) },
      ],
    };

    const normalized = normalizeChartOption(legacy);
    expect(normalized?.grid).toMatchObject({
      left: 16,
      right: 16,
      bottom: 16,
      containLabel: false,
      outerBoundsMode: "auto",
      outerBoundsContain: "all",
      outerBoundsClampWidth: "40%",
      outerBoundsClampHeight: "45%",
    });
    const xAxis = normalized?.xAxis as Record<string, unknown>;
    expect(xAxis.nameLocation).toBe("middle");
    expect(xAxis.axisLine).toMatchObject({ onZero: false });
    // Original category data stays intact for tooltips, drill-down, and table view.
    expect((xAxis.data as string[])[0]).toBe("上海浦东高新科技有限集团公司第1分公司");
    const xLabel = xAxis.axisLabel as {
      rotate: number;
      hideOverlap: boolean;
      overflow: string;
      ellipsis: string;
      formatter: (raw: unknown) => string;
    };
    expect(xLabel.rotate).toBe(30);
    expect(xLabel.hideOverlap).toBe(true);
    expect(xLabel.overflow).toBe("truncate");
    expect(xLabel.ellipsis).toBe("…");
    expect(typeof xLabel.formatter).toBe("function");
    const formatted = xLabel.formatter("上海浦东高新科技有限集团公司第1分公司");
    expect(formatted.endsWith("…")).toBe(true);
    expect(formatted.length).toBeLessThan("上海浦东高新科技有限集团公司第1分公司".length);
    expect(xLabel.formatter("华东")).toBe("华东");

    const yAxis = normalized?.yAxis as Record<string, unknown>;
    expect(yAxis.nameTextStyle).toMatchObject({ align: "left", overflow: "truncate" });
    expect(normalized?.legend).toMatchObject({ type: "scroll", top: 4 });

    // Idempotent across a second normalization pass (e.g. offscreen light-mode PNG export).
    const secondPass = normalizeChartOption(normalized);
    const secondLabel = (secondPass?.xAxis as { axisLabel: { formatter: (raw: unknown) => string } })
      .axisLabel;
    expect(secondLabel.formatter("上海浦东高新科技有限集团公司第1分公司")).toBe(formatted);

    // Scatter value xAxis must not attach category truncation formatter.
    const scatterNorm = normalizeChartOption({
      xAxis: { type: "value", name: "单价" },
      yAxis: { type: "value", name: "销量" },
      series: [{ type: "scatter", data: [[100.5, 20]] }],
    });
    expect(
      (scatterNorm?.xAxis as { axisLabel: { formatter?: unknown } }).axisLabel.formatter,
    ).toBeUndefined();
  });

  it("renders Cartesian charts via ECharts 6 SSR SVG without LegacyGridContainLabel warnings or viewport clipping", () => {
    setupECharts([
      BarChart,
      LineChart,
      PieChart,
      ScatterChart,
      GridComponent,
      LegendComponent,
      TitleComponent,
      TooltipComponent,
      LabelLayout,
      SVGRenderer,
    ]);

    const legacy = {
      legend: { top: 0, type: "scroll" },
      grid: { left: 48, right: 24, top: 56, bottom: 48, containLabel: true },
      xAxis: {
        type: "category",
        name: "客户名称",
        data: Array.from({ length: 15 }, (_, i) => `上海浦东高新科技有限集团公司第${i + 1}分公司`),
        axisLabel: { rotate: 30 },
      },
      yAxis: { type: "value", name: "合同金额" },
      series: [
        { name: "2025年", type: "bar", data: Array.from({ length: 15 }, (_, i) => (i + 1) * 100) },
        { name: "2026年", type: "bar", data: Array.from({ length: 15 }, (_, i) => (i + 1) * 120) },
      ],
    };

    const normalized = normalizeChartOption(legacy);
    expect(normalized).not.toBeNull();

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Provide a deterministic measureText context only for this SSR test so jsdom does not emit
    // unimplemented canvas warnings and ECharts measures Chinese/ASCII label widths realistically.
    const canvasSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((() => ({
        font: "",
        measureText: (text: string) => ({
          width: [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 127 ? 12 : 7), 0),
        }),
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext);
    const width = 420;
    const height = 240;
    const chart = init(null as unknown as HTMLElement, undefined, {
      renderer: "svg",
      ssr: true,
      width,
      height,
    });
    try {
      chart.setOption(normalized as Record<string, unknown>);
      const svg = chart.renderToSVGString();

      const logged = [...logSpy.mock.calls, ...warnSpy.mock.calls].flat().join(" ");
      expect(logged).not.toContain("LegacyGridContainLabel");

      // Parse SVG <text> nodes and horizontal grid lines to verify plot height and text bounds.
      const texts = [...svg.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].map((match) => {
        const attrs = match[1] ?? "";
        const tr = (attrs.match(/transform="([^"]+)"/) ?? [])[1] ?? "";
        const tMatch = tr.match(/translate\(([-\d.]+)\s+([-\d.]+)\)/);
        const mMatch = tr.match(
          /matrix\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/,
        );
        const tx = tMatch ? Number(tMatch[1]) : mMatch ? Number(mMatch[5]) : 0;
        const ty = tMatch ? Number(tMatch[2]) : mMatch ? Number(mMatch[6]) : 0;
        return { text: match[2] ?? "", tx, ty };
      });

      const xAxisTitle = texts.find((node) => node.text === "客户名称");
      expect(xAxisTitle).toBeDefined();
      expect(xAxisTitle!.tx).toBeGreaterThan(40);
      expect(xAxisTitle!.tx).toBeLessThan(width - 40);
      expect(xAxisTitle!.ty).toBeLessThan(height);

      for (const node of texts) {
        expect(node.tx).toBeGreaterThanOrEqual(0);
        expect(node.tx).toBeLessThanOrEqual(width);
        expect(node.ty).toBeGreaterThanOrEqual(0);
        expect(node.ty).toBeLessThanOrEqual(height);
      }

      const hLines = [...svg.matchAll(/<path[^>]*d="([^"]+)"[^>]*>/g)]
        .map((match) => match[1]?.match(/^M([\d.]+)\s+([\d.]+)L([\d.]+)\s+([\d.]+)$/))
        .filter((match): match is RegExpMatchArray => Boolean(match))
        .map((match) => ({ y1: Number(match[2]), y2: Number(match[4]) }))
        .filter((line) => Math.abs(line.y1 - line.y2) < 1);
      expect(hLines.length).toBeGreaterThan(0);
      const gridHeight =
        Math.max(...hLines.map((l) => l.y1)) - Math.min(...hLines.map((l) => l.y1));
      expect(gridHeight).toBeGreaterThanOrEqual(60);
    } finally {
      chart.dispose();
      canvasSpy.mockRestore();
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

describe("chart view mode detection and transforms", () => {
  const barOption = {
    xAxis: { type: "category", name: "region", data: ["华东", "华北", "华南"] },
    yAxis: { type: "value", name: "gmv" },
    series: [{ type: "bar", name: "GMV", data: [120, 300, 180] }],
  };

  it("detects base modes and valid switch targets", () => {
    expect(detectChartBaseMode(barOption)).toBe("bar");
    expect(availableChartModes(barOption)).toEqual(["bar", "line", "area", "pie", "table"]);

    // Negative values disqualify pie conversion.
    const withNegative = {
      ...barOption,
      series: [{ type: "bar", name: "利润", data: [120, -30, 80] }],
    };
    expect(availableChartModes(withNegative)).toEqual(["bar", "line", "area", "table"]);

    // Multi-series disqualifies pie conversion.
    const multiSeries = {
      ...barOption,
      series: [
        { type: "line", name: "2025", data: [10, 20, 30] },
        { type: "line", name: "2026", data: [15, 25, 35] },
      ],
    };
    expect(availableChartModes(multiSeries)).toEqual(["bar", "line", "area", "table"]);

    // Area chart detection.
    const areaOption = {
      ...barOption,
      series: [{ type: "line", areaStyle: {}, name: "GMV", data: [120, 300, 180] }],
    };
    expect(detectChartBaseMode(areaOption)).toBe("area");

    // Scatter allows only scatter and table.
    const scatterOption = {
      xAxis: { type: "value", name: "单价" },
      yAxis: { type: "value", name: "销量" },
      series: [{ type: "scatter", name: "商品", data: [[10, 50], [20, 30]] }],
    };
    expect(detectChartBaseMode(scatterOption)).toBe("scatter");
    expect(availableChartModes(scatterOption)).toEqual(["scatter", "table"]);
  });

  it("transforms bar chart to line, area, pie and applies sort order", () => {
    const line = transformChartOption(barOption, "line", "desc");
    expect((line?.xAxis as { data: string[] }).data).toEqual(["华北", "华南", "华东"]);
    const lineSeries = (line?.series as { type: string; smooth?: boolean; data: number[] }[])[0]!;
    expect(lineSeries.type).toBe("line");
    expect(lineSeries.smooth).toBe(true);
    expect(lineSeries.data).toEqual([300, 180, 120]);

    const area = transformChartOption(barOption, "area", "asc");
    expect((area?.xAxis as { data: string[] }).data).toEqual(["华东", "华南", "华北"]);
    const areaSeries = (area?.series as { type: string; areaStyle?: object; data: number[] }[])[0]!;
    expect(areaSeries.type).toBe("line");
    expect(areaSeries.areaStyle).toEqual({});
    expect(areaSeries.data).toEqual([120, 180, 300]);

    const pie = transformChartOption(barOption, "pie", "default");
    const pieSeries = (pie?.series as { type: string; data: { name: string; value: number }[] }[])[0]!;
    expect(pieSeries.type).toBe("pie");
    expect(pieSeries).toMatchObject({
      radius: ["36%", "60%"],
      center: ["50%", "44%"],
      labelLayout: { hideOverlap: true },
    });
    expect(pie?.legend).toMatchObject({
      type: "scroll",
      bottom: 0,
      left: "center",
    });
    expect(pieSeries.data).toEqual([
      { name: "华北", value: 300 },
      { name: "华南", value: 180 },
      { name: "华东", value: 120 },
    ]);
  });

  it("converts pie charts to bar charts and preserves sort order", () => {
    const pieOption = {
      series: [
        {
          type: "pie",
          name: "占比",
          data: [
            { name: "A", value: 40 },
            { name: "B", value: 60 },
          ],
        },
      ],
    };
    expect(availableChartModes(pieOption)).toEqual(["pie", "bar", "line", "area", "table"]);

    const bar = transformChartOption(pieOption, "bar", "desc");
    expect((bar?.xAxis as { data: string[] }).data).toEqual(["B", "A"]);
    expect((bar?.series as { type: string; data: number[] }[])[0]).toMatchObject({
      type: "bar",
      data: [60, 40],
    });
  });

  it("extracts table rows for category, pie and scatter charts", () => {
    const catTable = extractChartTable(barOption, "desc");
    expect(catTable?.columns.map((c) => c.label)).toEqual(["region", "gmv"]);
    expect(catTable?.rows).toEqual([
      ["华北", 300],
      ["华南", 180],
      ["华东", 120],
    ]);

    const pieTable = extractChartTable({
      series: [
        {
          type: "pie",
          name: "销售额",
          data: [
            { name: "自营", value: 75 },
            { name: "分销", value: 25 },
          ],
        },
      ],
    });
    expect(pieTable?.columns.map((c) => c.label)).toEqual(["类别", "销售额", "占比"]);
    expect(pieTable?.rows).toEqual([
      ["自营", 75, 0.75],
      ["分销", 25, 0.25],
    ]);

    const scatterTable = extractChartTable({
      xAxis: { type: "value", name: "价格" },
      yAxis: { type: "value", name: "复购率" },
      series: [{ type: "scatter", name: "品类", data: [[100, 0.4]] }],
    });
    expect(scatterTable?.columns.map((c) => c.label)).toEqual(["价格", "复购率"]);
    expect(scatterTable?.rows).toEqual([[100, 0.4]]);
  });
});
