import { describe, expect, it } from "vitest";
import { DEFAULT_WATERMARK } from "./branding";
import {
  buildWatermarkLines,
  buildWatermarkSvg,
  escapeXml,
  formatWatermarkDate,
  formatWatermarkUser,
} from "./watermark";

describe("watermark helpers", () => {
  it("escapes XML characters and strips ASCII control characters", () => {
    expect(escapeXml(`A&B <tag> "x" 'y'\u0000\u0007\u007f`)).toBe(
      "A&amp;B &lt;tag&gt; &quot;x&quot; &apos;y&apos;",
    );
  });

  it("formats local dates and user labels cleanly", () => {
    expect(formatWatermarkDate(new Date(2026, 11, 3, 9, 5, 0))).toBe("2026-12-03");
    expect(formatWatermarkUser({ username: "alice", displayName: "Alice Lin" })).toBe(
      "Alice Lin (alice)",
    );
    expect(formatWatermarkUser({ username: "alice", displayName: "alice" })).toBe("alice");
    expect(formatWatermarkUser({ username: "alice", displayName: null })).toBe("alice");
    expect(formatWatermarkUser(null)).toBeNull();
  });

  it("builds multi-line watermark text capped to 3 base lines plus metadata line", () => {
    const fixedDate = new Date(2026, 11, 3, 12, 0, 0);
    const lines = buildWatermarkLines(
      {
        ...DEFAULT_WATERMARK,
        text: "Line 1\\nLine 2\nLine 3\nLine 4 ignored",
        showUser: true,
        showTime: true,
      },
      { username: "bob", displayName: "Bob" },
      fixedDate,
    );

    expect(lines).toEqual(["Line 1", "Line 2", "Line 3", "Bob (bob) · 2026-12-03"]);

    const anonLines = buildWatermarkLines(
      {
        ...DEFAULT_WATERMARK,
        text: "Public Share",
        showUser: true,
        showTime: false,
      },
      null,
      fixedDate,
    );
    expect(anonLines).toEqual(["Public Share"]);
  });

  it("generates a 2x2 staggered SVG tile and expands cell bounds for long text", () => {
    const shortTile = buildWatermarkSvg({
      lines: ["DataChat"],
      fontSize: 14,
      angle: -24,
      opacity: 0.08,
      gapX: 220,
      gapY: 150,
      color: "#18181b",
    });

    expect(shortTile.width).toBe(440);
    expect(shortTile.height).toBe(300);
    expect(shortTile.svg).toContain('translate(110 75) rotate(-24)');
    expect(shortTile.svg).toContain('translate(330 225) rotate(-24)');
    expect(shortTile.svg).toContain('fill="#18181b"');
    expect(shortTile.svg).toContain('fill-opacity="0.08"');
    expect(shortTile.dataUri.startsWith('url("data:image/svg+xml,')).toBe(true);

    const longTile = buildWatermarkSvg({
      lines: ["这是一个非常长的企业内部机密数据水印标题用于测试自动扩充网格宽度"],
      fontSize: 20,
      angle: -15,
      opacity: 0.1,
      gapX: 160,
      gapY: 100,
      color: "#18181b",
    });

    expect(longTile.width).toBeGreaterThan(160 * 2);
    expect(longTile.height).toBeGreaterThan(100 * 2);
  });
});
