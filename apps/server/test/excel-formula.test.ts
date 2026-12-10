import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  evaluateWorkbookFormulas,
  hydrateXlsxFormulasIfNeeded,
} from "../src/services/excel-formula.js";

async function buildWorkbookBuffer(
  build: (wb: ExcelJS.Workbook) => void,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  build(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("excel-formula", () => {
  it("evaluates chained single-sheet and cross-sheet formulas with custom aggregations and lookups", async () => {
    const wb = new ExcelJS.Workbook();
    const detail = wb.addWorksheet("05-运单明细");
    detail.addRow(["大区", "时效档", "金额"]);
    detail.addRow(["华东", "24h", 100]);
    detail.addRow(["华东", "48h", 200]);
    detail.addRow(["华南", "24h", 150]);
    detail.addRow(["华南", "24h", 50]);

    const summary = wb.addWorksheet("01-履约总览");
    summary.addRow(["大区", "单量金额", "占比", "评分", "等级", "排名", "扣款"]);
    summary.addRow([
      "华东",
      { formula: "SUMIFS('05-运单明细'!C2:C5,'05-运单明细'!A2:A5,A2)" },
      { formula: "IFERROR(B2/$B$4,0)" },
      { formula: "ROUND(C2*100,1)" },
      { formula: 'IF(D2>=50,"A","B")' },
      { formula: "RANK(D2,$D$2:$D$3,0)" },
      { formula: "IF(F2=1,0,100)" },
    ]);
    summary.addRow([
      "华南",
      { formula: "SUMIFS('05-运单明细'!C2:C5,'05-运单明细'!A2:A5,A3)" },
      { formula: "IFERROR(B3/$B$4,0)" },
      { formula: "ROUND(C3*100,1)" },
      { formula: 'IF(D3>=50,"A","B")' },
      { formula: "RANK(D3,$D$2:$D$3,0)" },
      { formula: "IF(F3=1,0,100)" },
    ]);
    summary.addRow([
      "合计",
      { formula: "SUM(B2:B3)" },
      { formula: "SUM(C2:C3)" },
      { formula: "MAX(D2:D3)" },
      { formula: 'INDEX(A2:A3,MATCH(MAX(B2:B3),B2:B3,0),1)' },
      { formula: "COUNTIFS('05-运单明细'!A2:A5,\"华南\",'05-运单明细'!B2:B5,\"24h\")" },
      { formula: "SUMPRODUCT(B2:B3,C2:C3)" },
    ]);

    const evalRes = evaluateWorkbookFormulas(wb);
    expect(evalRes.failedCount).toBe(0);
    expect(evalRes.errorCount).toBe(0);

    const s = evalRes.bySheetAddress.get("01-履约总览")!;
    expect(s.get("B2")).toBe(300);
    expect(s.get("B3")).toBe(200);
    expect(s.get("B4")).toBe(500);
    expect(s.get("C2")).toBeCloseTo(0.6, 6);
    expect(s.get("C3")).toBeCloseTo(0.4, 6);
    expect(s.get("C4")).toBeCloseTo(1, 6);
    expect(s.get("D2")).toBe(60);
    expect(s.get("D3")).toBe(40);
    expect(s.get("D4")).toBe(60);
    expect(s.get("E2")).toBe("A");
    expect(s.get("E3")).toBe("B");
    expect(s.get("E4")).toBe("华东");
    expect(s.get("F2")).toBe(1);
    expect(s.get("F3")).toBe(2);
    expect(s.get("F4")).toBe(2);
    expect(s.get("G2")).toBe(0);
    expect(s.get("G3")).toBe(100);
    expect(s.get("G4")).toBeCloseTo(300 * 0.6 + 200 * 0.4, 6);
  });

  it("handles circular references, merged slave cells, full-column refs, and unsupported functions safely", () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("安全测试");
    ws.addRow(["标题"]);
    ws.mergeCells("A1:C1");
    ws.addRow([10, 20, { formula: "SUM(A:A)" }]);
    ws.addRow([{ formula: "A3+1" }, { formula: "B3" }, { formula: "NONEXISTENT_FN(A2)" }]);

    const evalRes = evaluateWorkbookFormulas(wb);
    expect(evalRes.bySheetAddress.get("安全测试")?.get("C2")).toBe(10);
    expect(evalRes.errorCount).toBeGreaterThanOrEqual(1);
    expect(evalRes.failedCount).toBe(1);
  });

  it("hydrates uncached formula <v> values into .xlsx zip while keeping formulas intact", async () => {
    const rawBuf = await buildWorkbookBuffer((wb) => {
      const ws = wb.addWorksheet("01-汇总");
      ws.addRow(["指标", "值"]);
      ws.addRow(["基数", 100]);
      ws.addRow(["倍数", { formula: "B2*2" }]);
      ws.addRow(["状态", { formula: 'IF(B3>=200,"达标","未达标")' }]);
      ws.addRow(["是否达标", { formula: "B3>=200" }]);
    });

    // Inject empty <v/> like openpyxl does when saving uncached formulas.
    const zip = await JSZip.loadAsync(rawBuf);
    const s1Xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    zip.file(
      "xl/worksheets/sheet1.xml",
      s1Xml.replace(/<v>[^<]*<\/v>/g, (m, offset, full) => {
        const before = full.slice(Math.max(0, offset - 60), offset);
        return before.includes("<f>") ? "<v/>" : m;
      }),
    );
    const uncachedBuf = await zip.generateAsync({ type: "nodebuffer" });

    const hydratedBuf = await hydrateXlsxFormulasIfNeeded(uncachedBuf);
    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(Uint8Array.from(hydratedBuf).buffer);
    const ws = reloaded.getWorksheet("01-汇总")!;
    expect(ws.getCell("B3").value).toMatchObject({ formula: "B2*2", result: 200 });
    expect(ws.getCell("B4").value).toMatchObject({
      formula: 'IF(B3>=200,"达标","未达标")',
      result: "达标",
    });
    expect(ws.getCell("B5").value).toMatchObject({
      formula: "B3>=200",
      result: true,
    });
  });
});
