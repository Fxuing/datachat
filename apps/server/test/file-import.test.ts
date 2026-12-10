import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  FILE_MAX_SIZE_BYTES,
  FileImportError,
  loadXlsxWorkbook,
  parseUploadedFiles,
} from "../src/services/file-import.js";

async function makeXlsxBuffer(
  build: (workbook: ExcelJS.Workbook) => void,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  build(workbook);
  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.from(raw);
}

/**
 * Inject openpyxl-style embedded chart drawing, Excel table with `/xl/tables/table1.xml` target,
 * and VML/comments parts that trigger ExcelJS `reading 'anchors'` and `reading 'name'` crashes.
 */
async function injectOpenpyxlChartAndTableXml(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  zip.file(
    "xl/charts/chart1.xml",
    `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"></c:chartSpace>`,
  );
  zip.file(
    "xl/drawings/drawing1.xml",
    `<wsDr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><oneCellAnchor><from><col>0</col><colOff>0</colOff><row>5</row><rowOff>0</rowOff></from><ext cx="100" cy="100"/><graphicFrame><nvGraphicFramePr><cNvPr id="1" name="Chart 1"/><cNvGraphicFramePr/></nvGraphicFramePr><xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></graphicFrame><clientData/></oneCellAnchor></wsDr>`,
  );
  zip.file(
    "xl/drawings/_rels/drawing1.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="/xl/charts/chart1.xml" Id="rId1"/></Relationships>`,
  );
  zip.file(
    "xl/tables/table1.xml",
    `<table id="1" name="tblTest" displayName="tblTest" ref="A2:C4" headerRowCount="1" xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><tableColumns count="3"><tableColumn id="1" name="A"/><tableColumn id="2" name="B"/><tableColumn id="3" name="C"/></tableColumns></table>`,
  );
  zip.file("xl/comments/comment1.xml", `<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>`);
  zip.file("xl/drawings/commentsDrawing1.vml", `<xml/>`);
  zip.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="/xl/drawings/drawing1.xml" Id="rId1"/>` +
      `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="/xl/tables/table1.xml" Id="rId2"/>` +
      `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="/xl/drawings/commentsDrawing1.vml" Id="rId3"/>` +
      `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="/xl/comments/comment1.xml" Id="rId4"/>` +
      `</Relationships>`,
  );

  const sheetXml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
  const patchedSheetXml = sheetXml.replace(
    "</worksheet>",
    `<drawing xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>` +
      `<legacyDrawing xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId3"/>` +
      `<tableParts count="1"><tablePart xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId2"/></tableParts>` +
      `</worksheet>`,
  );
  zip.file("xl/worksheets/sheet1.xml", patchedSheetXml);
  return zip.generateAsync({ type: "nodebuffer" });
}

/** Encode ASCII + GBK Chinese strings (minimal lookup for test strings). */
function encodeGbkMock(bytes: number[]): Buffer {
  return Buffer.from(bytes);
}

describe("parseUploadedFiles", () => {
  it("parses UTF-8 BOM CSV with quoted newlines and infers clean types", async () => {
    const csv = [
      "\uFEFF工号,身份证号,姓名,部门,下单日期,销售额,折扣率,备注",
      '00123,110101199001011234,张三,销售部,2026-08-01,"¥1,234.50",12.5%,"第一行\n第二行"',
      "00456,110101199202025678,李四,运营部,2026/8/2,¥200,5%,普通备注",
    ].join("\r\n");

    const result = await parseUploadedFiles([
      { fileName: "8月订单明细.csv", buffer: Buffer.from(csv, "utf8") },
    ]);

    expect(result.totalTables).toBe(1);
    expect(result.totalRows).toBe(2);
    const table = result.allTables[0]!;
    expect(table.tableName).toBe("t_8月订单明细");
    expect(table.columns).toEqual([
      {
        name: "工号",
        originalName: "工号",
        type: "TEXT",
        nullable: false,
        sampleValues: ["00123", "00456"],
      },
      {
        name: "身份证号",
        originalName: "身份证号",
        type: "TEXT",
        nullable: false,
        sampleValues: ["110101199001011234", "110101199202025678"],
      },
      {
        name: "姓名",
        originalName: "姓名",
        type: "TEXT",
        nullable: false,
        sampleValues: ["张三", "李四"],
      },
      {
        name: "部门",
        originalName: "部门",
        type: "TEXT",
        nullable: false,
        sampleValues: ["销售部", "运营部"],
      },
      {
        name: "下单日期",
        originalName: "下单日期",
        type: "DATE",
        nullable: false,
        sampleValues: ["2026-08-01", "2026-08-02"],
      },
      {
        name: "销售额",
        originalName: "销售额",
        type: "REAL",
        nullable: false,
        formatHint: "currency",
        sampleValues: ["1234.5", "200"],
      },
      {
        name: "折扣率",
        originalName: "折扣率",
        type: "REAL",
        nullable: false,
        formatHint: "percent",
        sampleValues: ["0.125", "0.05"],
      },
      {
        name: "备注",
        originalName: "备注",
        type: "TEXT",
        nullable: false,
        sampleValues: ["第一行\n第二行", "普通备注"],
      },
    ]);
    expect(table.rows).toEqual([
      ["00123", "110101199001011234", "张三", "销售部", "2026-08-01", 1234.5, 0.125, "第一行\n第二行"],
      ["00456", "110101199202025678", "李四", "运营部", "2026-08-02", 200, 0.05, "普通备注"],
    ]);
  });

  it("falls back to GB18030 decoding for legacy Chinese CSV exports", async () => {
    // GB18030 for: 测试,金额\n部门,100
    const buf = encodeGbkMock([
      0xb2, 0xe2, 0xca, 0xd4, 0x2c, 0xbd, 0xf0, 0xb6, 0xee, 0x0a,
      0xb2, 0xbf, 0xc3, 0xc5, 0x2c, 0x31, 0x30, 0x30,
    ]);
    const result = await parseUploadedFiles([{ fileName: "gbk.csv", buffer: buf }]);
    const table = result.allTables[0]!;
    expect(table.columns.map((c) => c.name)).toEqual(["测试", "金额"]);
    expect(table.columns[1]?.type).toBe("INTEGER");
    expect(table.rows).toEqual([["部门", 100]]);
  });

  it("supports semicolon CSV delimiters and preserves mixed columns as TEXT without losing values", async () => {
    const csv = "code;qty\nA01;10\nA02;暂无";
    const result = await parseUploadedFiles([{ fileName: "mixed.csv", buffer: Buffer.from(csv) }]);
    const table = result.allTables[0]!;
    expect(table.columns.map((c) => c.type)).toEqual(["TEXT", "TEXT"]);
    expect(table.rows).toEqual([
      ["A01", "10"],
      ["A02", "暂无"],
    ]);
  });

  it("handles XLSX merged title banners, merged data cells, formulas, UTC dates, hidden sheets, and manual headerRow", async () => {
    const buffer = await makeXlsxBuffer((wb) => {
      const hidden = wb.addWorksheet("隐藏表", { state: "hidden" });
      hidden.addRow(["a", "b"]);
      hidden.addRow([1, 2]);

      const sheet = wb.addWorksheet("销售台账");
      sheet.addRow(["2026年8月销售汇总表"]);
      sheet.mergeCells("A1:E1");
      sheet.addRow([]);
      sheet.addRow(["部门", "日期", "单价", "数量", "总额"]);
      sheet.addRow(["华东", new Date(Date.UTC(2026, 7, 15, 0, 0, 0)), 10, 2, { formula: "C4*D4", result: 20 }]);
      sheet.addRow(["华东", new Date(Date.UTC(2026, 7, 16, 14, 30, 0)), 15, 3, { error: "#DIV/0!" }]);
      sheet.mergeCells("A4:A5");
    });

    const autoParsed = await parseUploadedFiles([{ fileName: "台账.xlsx", buffer }]);
    expect(autoParsed.totalTables).toBe(1);
    expect(autoParsed.files[0]!.profile.complexity).toBe("standard");
    expect(autoParsed.files[0]!.profile.hiddenSheetCount).toBe(1);
    const table = autoParsed.allTables[0]!;
    expect(autoParsed.files[0]!.detectedHeaderRow).toBe(3);
    expect(autoParsed.files[0]!.headerRow).toBe(3);
    expect(table.tableName).toBe("销售台账");
    expect(table.columns.map((c) => c.type)).toEqual([
      "TEXT",
      "DATETIME",
      "INTEGER",
      "INTEGER",
      "INTEGER",
    ]);
    expect(table.rows).toEqual([
      ["华东", "2026-08-15 00:00:00", 10, 2, 20],
      ["华东", "2026-08-16 14:30:00", 15, 3, null],
    ]);
    expect(table.warnings.join(" ")).toContain("合并单元格");
    expect(table.warnings.join(" ")).toContain("公式错误");

    // Manual override to row 4 parses row 4 as header and row 5 as data
    const manualParsed = await parseUploadedFiles([
      { fileName: "台账.xlsx", buffer, headerRow: 4 },
    ]);
    expect(manualParsed.files[0]!.headerRow).toBe(4);
    expect(manualParsed.allTables[0]!.rowCount).toBe(1);
  });

  it("sanitizes duplicate/reserved identifiers and deduplicates against existing conversation tables", async () => {
    const csv = "sqlite_id,金额,金额,,col-5\n1,10,20,a,b";
    const result = await parseUploadedFiles(
      [{ fileName: "sales.csv", buffer: Buffer.from(csv) }],
      { existingTableNames: ["sales"], existingTableCount: 1, existingRowCount: 5 },
    );
    const table = result.allTables[0]!;
    expect(table.tableName).toBe("sales_2");
    expect(table.columns.map((c) => c.name)).toEqual([
      "c_sqlite_id",
      "金额",
      "金额_2",
      "col_4",
      "col_5",
    ]);
    expect(table.columns[2]?.originalName).toBe("金额");
  });

  it("rejects .xls, empty files, oversized buffers, and conversation limits", async () => {
    await expect(
      parseUploadedFiles([{ fileName: "old.xls", buffer: Buffer.from("abc") }]),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });

    await expect(
      parseUploadedFiles([{ fileName: "empty.csv", buffer: Buffer.alloc(0) }]),
    ).rejects.toMatchObject({ code: "EMPTY_FILE" });

    await expect(
      parseUploadedFiles([
        { fileName: "huge.csv", buffer: Buffer.alloc(FILE_MAX_SIZE_BYTES + 1, 97) },
      ]),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE", statusCode: 413 });

    const smallCsv = Buffer.from("a,b\n1,2");
    await expect(
      parseUploadedFiles(
        Array.from({ length: 6 }, (_, i) => ({ fileName: `f${i}.csv`, buffer: smallCsv })),
      ),
    ).rejects.toMatchObject({ code: "TOO_MANY_FILES" });

    await expect(
      parseUploadedFiles([{ fileName: "f.csv", buffer: smallCsv }], {
        existingTableCount: 10,
      }),
    ).rejects.toBeInstanceOf(FileImportError);

    await expect(
      parseUploadedFiles([{ fileName: "f.csv", buffer: smallCsv }], {
        existingRowCount: 200_000,
      }),
    ).rejects.toMatchObject({ code: "TOO_MANY_ROWS" });
  });

  it("probes FineReport-style complex XLSX workbooks with multi-row headers, subtotals, uncached formulas, footer blocks, and hidden sheets", async () => {
    const buffer = await makeXlsxBuffer((wb) => {
      const hidden = wb.addWorksheet("参数隐藏页", { state: "hidden" });
      hidden.addRow(["参数", "值"]);
      hidden.addRow(["口径", "含税"]);

      const sheet = wb.addWorksheet("区域经营分析");
      sheet.addRow(["2026年区域经营对比报表"]);
      sheet.mergeCells("A1:G1");
      sheet.addRow(["区域", "Q1", null, null, "Q2", null, null]);
      sheet.addRow([null, "收入", "成本", "毛利", "收入", "成本", "毛利"]);
      sheet.mergeCells("A2:A3");
      sheet.mergeCells("B2:D2");
      sheet.mergeCells("E2:G2");
      sheet.addRow(["华东", 100, 60, { formula: "B4-C4", result: 40 }, 120, 70, { formula: "E4-F4" }]);
      sheet.addRow(["华北", 80, 50, 30, 90, 55, { formula: "UNSUPPORTED_CUSTOM_FN(E5)" }]);
      sheet.addRow(["小计", 180, 110, 70, 210, 125, 85]);
      sheet.addRow(["总计", 180, 110, 70, 210, 125, 85]);
      sheet.addRow([]);
      sheet.addRow(["注：以上数据为帆软导出样例", "统计口径", "人民币万元"]);
    });

    const parsed = await parseUploadedFiles([{ fileName: "帆软经营报表.xlsx", buffer }]);
    const file = parsed.files[0]!;
    expect(file.profile.complexity).toBe("complex");
    expect(file.profile.hiddenSheetCount).toBe(1);
    expect(file.profile.sheetCount).toBe(2);

    const mainSheet = file.profile.sheets.find((s) => s.sheetName === "区域经营分析")!;
    expect(mainSheet.multiRowHeaderLikely).toBe(true);
    expect(mainSheet.subtotalRows).toEqual([6, 7]);
    expect(mainSheet.subtotalRowCount).toBe(2);
    expect(mainSheet.multiBlockLikely).toBe(true);
    // Computable E4-F4 evaluated to 50 automatically; only UNSUPPORTED_CUSTOM_FN(E5) stays uncached.
    expect(mainSheet.uncachedFormulaCount).toBe(1);
    expect(parsed.allTables[0]!.rows[0]![6]).toBe(50);
    expect(parsed.allTables[0]!.rows[1]![6]).toBeNull();
    expect(mainSheet.mergedRanges).toEqual(
      expect.arrayContaining(["A1:G1", "A2:A3", "B2:D2", "E2:G2"]),
    );

    const warningsText = parsed.allTables[0]!.warnings.join(" ");
    expect(warningsText).toContain("已自动重算");
    expect(warningsText).toContain("复杂报表结构");
    expect(warningsText).toContain("未缓存结果");
  });

  it("evaluates uncached Excel formulas during import and trims leading all-blank margin columns", async () => {
    const buffer = await makeXlsxBuffer((wb) => {
      const sheet = wb.addWorksheet("01-经营总览");
      sheet.addRow([null, "经营总览"]);
      sheet.mergeCells("B1:E1");
      sheet.addRow([]);
      sheet.addRow([null, "大区", "销售额", "占比", "排名"]);
      sheet.addRow([null, "华东大区", 600, { formula: "IFERROR(C4/$C$6,0)" }, { formula: "RANK(C4,$C$4:$C$5,0)" }]);
      sheet.addRow([null, "华南大区", 400, { formula: "IFERROR(C5/$C$6,0)" }, { formula: "RANK(C5,$C$4:$C$5,0)" }]);
      sheet.addRow([null, "合计", { formula: "SUM(C4:C5)" }, { formula: "SUM(D4:D5)" }, null]);
    });

    const parsed = await parseUploadedFiles([{ fileName: "门店经营.xlsx", buffer }]);
    const table = parsed.allTables[0]!;
    // Leading blank Column A must be trimmed instead of producing col_1 = NULL.
    expect(table.columns.map((c) => c.name)).toEqual(["大区", "销售额", "占比", "排名"]);
    expect(table.columns.map((c) => c.type)).toEqual(["TEXT", "INTEGER", "REAL", "INTEGER"]);
    expect(table.rows).toEqual([
      ["华东大区", 600, 0.6, 1],
      ["华南大区", 400, 0.4, 2],
      ["合计", 1000, 1, null],
    ]);
    expect(parsed.files[0]!.profile.sheets[0]!.uncachedFormulaCount).toBe(0);
  });

  it("recovers when .xlsx contains openpyxl-style charts, drawings, VML comments, or /xl/tables refs that crash ExcelJS", async () => {
    const cleanBuffer = await makeXlsxBuffer((wb) => {
      const sheet = wb.addWorksheet("履约考核");
      sheet.addRow(["履约总览"]);
      sheet.mergeCells("A1:C1");
      sheet.addRow(["承运商", "准时率", "得分"]);
      sheet.addRow(["顺丰", 0.98, { formula: "B3*100", result: 98 }]);
      sheet.addRow(["京东", 0.96, { formula: "B4*100" }]);
    });

    const directLoad = await loadXlsxWorkbook(cleanBuffer);
    expect(directLoad.sanitized).toBe(false);

    const chartBuffer = await injectOpenpyxlChartAndTableXml(cleanBuffer);

    // Direct ExcelJS load reproduces the crash; loadXlsxWorkbook recovers cleanly.
    const rawWb = new ExcelJS.Workbook();
    await expect(rawWb.xlsx.load(Uint8Array.from(chartBuffer).buffer)).rejects.toThrow(/anchors/);

    const recovered = await loadXlsxWorkbook(chartBuffer);
    expect(recovered.sanitized).toBe(true);

    const parsed = await parseUploadedFiles([{ fileName: "物流考核.xlsx", buffer: chartBuffer }]);
    expect(parsed.totalTables).toBe(1);
    const table = parsed.allTables[0]!;
    expect(table.rows).toEqual([
      ["顺丰", 0.98, 98],
      ["京东", 0.96, 96],
    ]);
    const sheetProfile = parsed.files[0]!.profile.sheets[0]!;
    expect(sheetProfile.mergedRanges).toContain("A1:C1");
    expect(sheetProfile.uncachedFormulaCount).toBe(0);

    await expect(
      parseUploadedFiles([{ fileName: "broken.xlsx", buffer: Buffer.from("not-a-zip-archive") }]),
    ).rejects.toMatchObject({ code: "PARSE_ERROR" });
  });
});
