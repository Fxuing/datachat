import JSZip from "jszip";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import {
  AttachmentParseError,
  parseAttachmentBuffer,
  renderPdfPagePng,
  searchAttachmentChunks,
} from "../src/services/attachment-parser.js";

// Valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

async function makeTestDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Default Extension="png" ContentType="image/png"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png"/>
    </Relationships>`,
  );
  zip.file("word/media/chart.png", TINY_PNG);
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <w:body>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
          <w:r><w:t>2026 Q3 经营复盘</w:t></w:r>
        </w:p>
        <w:p>
          <w:r><w:t>核心指标毛利率稳步提升，详见下表与插图。</w:t></w:r>
          <w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r>
        </w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>区域</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>销售额</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>华东</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>1,200</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>华南</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>950</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

function makeTestPdf(): Buffer {
  const doc = new mupdf.PDFDocument();
  const font = new mupdf.Font("Helvetica");
  const res = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
  const textPageContent =
    "BT /F1 12 Tf 72 720 Td (Quarterly Financial Summary Report 2026 - Gross Margin Analysis and Revenue Growth Details) Tj ET";
  const page1 = doc.addPage([0, 0, 595, 842], 0, res, textPageContent);
  doc.insertPage(-1, page1);
  // Second page has no text -> detected as scanned/low-text page
  const page2 = doc.addPage([0, 0, 595, 842], 0, res, "");
  doc.insertPage(-1, page2);
  return Buffer.from(doc.saveToBuffer("").asUint8Array());
}

describe("attachment-parser", () => {
  it("parses .docx headings, text, embedded tables, and embedded images in order", async () => {
    const docx = await makeTestDocx();
    const parsed = await parseAttachmentBuffer({ fileName: "review.docx", buffer: docx });

    expect(parsed.fileType).toBe("docx");
    expect(parsed.hasVisualContent).toBe(true);
    expect(parsed.imageCount).toBe(1);
    expect(parsed.images[0]).toMatchObject({
      imageId: "img_1",
      label: "chart.png",
      mimeType: "image/png",
      width: 1,
      height: 1,
      kind: "embedded",
    });
    expect(parsed.outline).toEqual([{ level: 1, title: "2026 Q3 经营复盘", chunkIndex: 0 }]);
    expect(parsed.tableCount).toBe(1);
    expect(parsed.tables[0]).toMatchObject({
      tableId: "table_1",
      rowCount: 2,
      columns: [
        { name: "区域", type: "string" },
        { name: "销售额", type: "number" },
      ],
      rows: [
        ["华东", 1200],
        ["华南", 950],
      ],
    });
    const combinedText = parsed.chunks.map((c) => c.text).join("\n");
    expect(combinedText).toContain("# 2026 Q3 经营复盘");
    expect(combinedText).toContain("[图片 img_1: chart.png]");
    expect(combinedText).toContain("| 区域 | 销售额 |");
  });

  it("parses .pdf pages, flags low-text scanned pages, and renders PNG pages on demand", async () => {
    const pdf = makeTestPdf();
    const parsed = await parseAttachmentBuffer({ fileName: "report.pdf", buffer: pdf });

    expect(parsed.fileType).toBe("pdf");
    expect(parsed.pageCount).toBe(2);
    expect(parsed.scannedPages).toEqual([2]);
    expect(parsed.hasVisualContent).toBe(true);
    expect(parsed.images).toHaveLength(1);
    expect(parsed.images[0]).toMatchObject({
      imageId: "page_2",
      pageNumber: 2,
      kind: "pdf_page",
    });
    expect(parsed.chunks[0]?.text).toContain("Quarterly Financial Summary Report 2026");

    const png = renderPdfPagePng(pdf, 1);
    expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it("parses markdown outlines and supports Chinese + English chunk search", async () => {
    const md = Buffer.from(
      "# 指标口径说明\n\n毛利率 = (营业收入 - 营业成本) / 营业收入。\n\n## 注意事项\n\n退款订单不计入净GMV。",
      "utf8",
    );
    const parsed = await parseAttachmentBuffer({ fileName: "metrics.md", buffer: md });
    expect(parsed.fileType).toBe("md");
    expect(parsed.hasVisualContent).toBe(false);
    expect(parsed.outline).toHaveLength(2);

    const hits = searchAttachmentChunks(
      [{ attachmentId: "att-1", fileName: "metrics.md", chunks: parsed.chunks }],
      "毛利率",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.snippet).toContain("毛利率");
  });

  it("parses standalone PNG images and rejects spoofed magic bytes or legacy .doc", async () => {
    const img = await parseAttachmentBuffer({ fileName: "snap.png", buffer: TINY_PNG });
    expect(img.fileType).toBe("image");
    expect(img.hasVisualContent).toBe(true);
    expect(img.images[0]).toMatchObject({ width: 1, height: 1, kind: "standalone" });

    await expect(
      parseAttachmentBuffer({ fileName: "fake.png", buffer: Buffer.from("not-a-png") }),
    ).rejects.toMatchObject({ code: "INVALID_IMAGE" });

    await expect(
      parseAttachmentBuffer({ fileName: "fake.pdf", buffer: Buffer.from("not-a-pdf") }),
    ).rejects.toMatchObject({ code: "PARSE_ERROR" });

    await expect(
      parseAttachmentBuffer({ fileName: "old.doc", buffer: Buffer.from("abc") }),
    ).rejects.toBeInstanceOf(AttachmentParseError);
  });
});
