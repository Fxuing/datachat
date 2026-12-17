import { describe, expect, it } from "vitest";
import { HARD_RULES, renderSystemPrompt, type PromptCapabilities } from "../src/agent/prompt.js";

describe("renderSystemPrompt", () => {
  const now = new Date("2026-11-06T08:00:00.000Z");
  const fullCapabilities: PromptCapabilities = {
    skills: true,
    visualization: true,
    codeAnalysis: true,
    excelExport: true,
    reports: true,
  };

  const defaultPrompt = renderSystemPrompt({
    datasourceName: "销售库",
    datasourceType: "mysql",
    database: "sales",
    now,
  });

  const fullPrompt = renderSystemPrompt({
    datasourceName: "销售库",
    datasourceType: "mysql",
    database: "sales",
    capabilities: fullCapabilities,
    now,
  });

  it("injects datasource name, dialect, database and hour-precision time at the end", () => {
    expect(defaultPrompt).toContain("销售库");
    expect(defaultPrompt).toContain("MySQL");
    expect(defaultPrompt).toContain("sales");
    expect(defaultPrompt).toContain("当前时间：2026-11-06T08:00Z");
    expect(defaultPrompt.indexOf("当前时间：")).toBeGreaterThan(defaultPrompt.indexOf("## 硬性规则"));
  });

  it("keeps the rendered prompt identical within the same hour for prompt caching", () => {
    const later = renderSystemPrompt({
      datasourceName: "销售库",
      datasourceType: "mysql",
      database: "sales",
      capabilities: fullCapabilities,
      now: new Date("2026-11-06T08:47:29.999Z"),
    });
    expect(later).toBe(fullPrompt);
  });

  it("labels postgres as PostgreSQL", () => {
    const postgres = renderSystemPrompt({
      datasourceName: "analytics",
      datasourceType: "postgres",
      database: "warehouse",
    });
    expect(postgres).toContain("PostgreSQL");
    expect(postgres).not.toContain("MySQL");
  });

  it("appends the eight hard rules", () => {
    expect(HARD_RULES).toHaveLength(8);
    for (const [index, rule] of HARD_RULES.entries()) {
      expect(defaultPrompt).toContain(`${index + 1}. ${rule}`);
    }
    expect(defaultPrompt).toContain("## 硬性规则");
  });

  it("fails closed for optional capabilities by default while keeping core + visualization", () => {
    expect(defaultPrompt).toContain("[[result:<artifactId>]]");
    expect(defaultPrompt).toContain("[[chart:<chartArtifactId>]]");
    expect(defaultPrompt).toContain("```mermaid");

    expect(defaultPrompt).not.toContain("python_analyze");
    expect(defaultPrompt).not.toContain("[[image:");
    expect(defaultPrompt).not.toContain("create_excel");
    expect(defaultPrompt).not.toContain("[[excel:");
    expect(defaultPrompt).not.toContain("create_report");
    expect(defaultPrompt).not.toContain("[[report:");
    expect(defaultPrompt).not.toContain("[[artifact:");
    expect(defaultPrompt).not.toContain("read_attachment");
    expect(defaultPrompt).not.toContain("capture_visual");
    expect(defaultPrompt).not.toContain("读取技能目录文档");
  });

  it("includes capture_visual guidance only when visualCapture and visualization are enabled", () => {
    const visionPrompt = renderSystemPrompt({
      datasourceName: "销售库",
      datasourceType: "mysql",
      database: "sales",
      capabilities: { visualization: true, visualCapture: true },
      now,
    });
    expect(visionPrompt).toContain("capture_visual");
    expect(visionPrompt).toContain("NO_ACTIVE_VIEWPORT");

    const disabledVisPrompt = renderSystemPrompt({
      datasourceName: "销售库",
      datasourceType: "mysql",
      database: "sales",
      capabilities: { visualization: false, visualCapture: true },
      now,
    });
    expect(disabledVisPrompt).not.toContain("capture_visual");
  });

  it("controls skill read guidance via capabilities.skills", () => {
    const withSkills = renderSystemPrompt({
      datasourceName: "销售库",
      datasourceType: "mysql",
      database: "sales",
      capabilities: { skills: true },
      now,
    });
    const withoutSkills = renderSystemPrompt({
      datasourceName: "销售库",
      datasourceType: "mysql",
      database: "sales",
      capabilities: { skills: false },
      now,
    });
    expect(withSkills).toContain("读取技能目录文档");
    expect(withoutSkills).not.toContain("读取技能目录文档");
  });

  it("guides report export requests including Word (.docx) when reports capability is enabled", () => {
    expect(fullPrompt).toContain("Word `.docx`");
    expect(fullPrompt).toContain("报告卡片");
    expect(fullPrompt).toContain("报告详情页");
    expect(fullPrompt).toContain("[[report:<reportId>]]");
    expect(fullPrompt).toContain("create_report");
    expect(fullPrompt).toContain("[[artifact:<id>]]");
  });

  it("instructs using create_excel and [[excel:<excelArtifactId>]] when excelExport is enabled", () => {
    const excelOnly = renderSystemPrompt({
      datasourceName: "销售库",
      datasourceType: "mysql",
      database: "sales",
      capabilities: { excelExport: true },
      now,
    });
    expect(excelOnly).toContain("create_excel");
    expect(excelOnly).toContain("[[excel:<excelArtifactId>]]");
    expect(excelOnly).not.toContain("python_analyze");

    expect(fullPrompt).toContain("create_excel");
    expect(fullPrompt).toContain("或 `python_analyze`");
  });

  it("enforces SQL-vs-Python boundaries and truncated input warnings when codeAnalysis is enabled", () => {
    expect(fullPrompt).toContain("python_analyze");
    expect(fullPrompt).toContain("make_chart");
    expect(fullPrompt).toContain("[[image:<imageArtifactId>]]");
    expect(fullPrompt).toContain("[[image:<id>]]");
    expect(fullPrompt).toContain("COUNT` / `SUM` / `AVG`");
    expect(fullPrompt).toContain("truncated: true");
  });

  it("labels sqlite file analysis and adapts complex Excel guidance to codeAnalysis", () => {
    const sqliteNoPython = renderSystemPrompt({
      datasourceName: "销售表.xlsx",
      datasourceType: "sqlite",
      database: "uploaded_files",
      capabilities: { fileExcel: true, codeAnalysis: false },
      now,
    });
    expect(sqliteNoPython).toContain("SQLite（上传文件临时库）");
    expect(sqliteNoPython).toContain("## SQLite 方言要点");
    expect(sqliteNoPython).toContain("strftime");
    expect(sqliteNoPython).toContain("inspect_excel");
    expect(sqliteNoPython).toContain("未开启 Python 清洗沙箱");
    expect(sqliteNoPython).not.toContain("python_analyze");

    const sqliteWithPython = renderSystemPrompt({
      datasourceName: "销售表.xlsx",
      datasourceType: "sqlite",
      database: "uploaded_files",
      capabilities: { fileExcel: true, codeAnalysis: true },
      now,
    });
    expect(sqliteWithPython).toContain("python_analyze");
    expect(sqliteWithPython).toContain("复杂/不规则 Excel 原件清洗");
  });

  it("labels document attachments and includes attachment + non-vision guidance", () => {
    const docPrompt = renderSystemPrompt({
      datasourceName: "财报.pdf",
      datasourceType: "document",
      database: "uploaded_attachments",
      now,
    });
    expect(docPrompt).toContain("上传文档 / 图片附件");
    expect(docPrompt).not.toContain("## SQLite 方言要点");
    expect(docPrompt).toContain("read_attachment");
    expect(docPrompt).toContain("inspect_attachment_image");
    expect(docPrompt).toContain("未能解析");
  });

  it("omits visualization module when visualization is disabled for benchmark evals", () => {
    const benchmarkPrompt = renderSystemPrompt({
      datasourceName: "销售库",
      datasourceType: "mysql",
      database: "sales",
      capabilities: {
        skills: false,
        visualization: false,
        codeAnalysis: false,
        excelExport: false,
        reports: false,
        fileExcel: false,
        documentOnly: false,
      },
      now,
    });
    expect(benchmarkPrompt).toContain("db_schema");
    expect(benchmarkPrompt).toContain("db_query");
    expect(benchmarkPrompt).toContain("## 硬性规则");
    expect(benchmarkPrompt).not.toContain("make_chart");
    expect(benchmarkPrompt).not.toContain("[[chart:");
    expect(benchmarkPrompt).not.toContain("[[result:");
    expect(benchmarkPrompt).not.toContain("```mermaid");
    expect(benchmarkPrompt).not.toMatch(/\{\{\w+\}\}/);
  });

  it("leaves no unresolved placeholders across capability combinations", () => {
    for (const candidate of [defaultPrompt, fullPrompt]) {
      expect(candidate).not.toMatch(/\{\{\w+\}\}/);
    }
  });
});
