import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  SKILL_MAX_CONTENT_LENGTH,
  SKILL_MAX_FILES,
  SKILL_MAX_SINGLE_FILE_BYTES,
  SKILL_MAX_UPLOAD_BYTES,
  SkillArchiveError,
  normalizeSkillRelPath,
  parseSkillArchive,
} from "../src/agent/skill-archive.js";

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntryInput {
  name: string;
  data: Buffer | string;
  deflate?: boolean;
  externalAttr?: number;
}

function makeZip(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const rawData = typeof entry.data === "string" ? Buffer.from(entry.data, "utf8") : entry.data;
    const method = entry.deflate ? 8 : 0;
    const compressed = entry.deflate ? zlib.deflateRawSync(rawData) : rawData;
    const nameBuf = Buffer.from(entry.name, "utf8");
    const checksum = crc32(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(entry.externalAttr ?? 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe("normalizeSkillRelPath", () => {
  it("normalizes nested POSIX paths and rejects SKILL.md and unsafe paths", () => {
    expect(normalizeSkillRelPath("./references\\guide.md")).toBe("references/guide.md");
    expect(() => normalizeSkillRelPath("SKILL.md")).toThrow(SkillArchiveError);
    expect(() => normalizeSkillRelPath("skill.md")).toThrow(SkillArchiveError);
    expect(() => normalizeSkillRelPath("../secret.txt")).toThrow(SkillArchiveError);
    expect(() => normalizeSkillRelPath("/etc/passwd")).toThrow(SkillArchiveError);
    expect(() => normalizeSkillRelPath("C:\\windows\\win.ini")).toThrow(SkillArchiveError);
    expect(() => normalizeSkillRelPath(".git/config")).toThrow(SkillArchiveError);
  });
});

describe("parseSkillArchive", () => {
  it("parses .zip and .skill bundles (store & deflate), classifying scripts and binaries", () => {
    const zip = makeZip([
      {
        name: "SKILL.md",
        data: "---\nname: Revenue-Guide\ndescription: 收入分析规范\n---\n\n# 收入规范\n",
        deflate: true,
      },
      {
        name: "references/metrics.md",
        data: "# 指标定义\n\nGMV = 订单总额\n",
        deflate: true,
      },
      {
        name: "scripts/calc.py",
        data: "print('hello')\n",
        deflate: false,
      },
      {
        name: "assets/logo.png",
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
        deflate: false,
      },
    ]);

    const parsed = parseSkillArchive(zip, "revenue-guide.skill");
    expect(parsed.suggestedName).toBe("revenue-guide");
    expect(parsed.nameValid).toBe(true);
    expect(parsed.description).toBe("收入分析规范");
    expect(parsed.scriptCount).toBe(1);
    expect(parsed.binaryCount).toBe(1);
    expect(parsed.files.map((f) => f.relPath)).toEqual([
      "assets/logo.png",
      "references/metrics.md",
      "scripts/calc.py",
    ]);
    expect(parsed.files.find((f) => f.relPath === "scripts/calc.py")).toMatchObject({
      isScript: true,
      isText: true,
    });
    expect(parsed.files.find((f) => f.relPath === "assets/logo.png")).toMatchObject({
      isScript: false,
      isText: false,
    });
    expect(parsed.warnings).toHaveLength(2);
    expect(parsed.warnings[0]).toContain("scripts/");
    expect(parsed.warnings[1]).toContain("二进制");
  });

  it("filters macOS junk entries BEFORE stripping a single top-level directory", () => {
    const zip = makeZip([
      { name: "__MACOSX/._my-skill", data: Buffer.from([0x00, 0x05, 0x16, 0x07]) },
      { name: "__MACOSX/my-skill/._SKILL.md", data: Buffer.from([0x00, 0x05]) },
      { name: "my-skill/.DS_Store", data: Buffer.from([0x00, 0x01]) },
      { name: "my-skill/._notes.md", data: "junk" },
      {
        name: "my-skill/SKILL.md",
        data: "---\ndescription: 目录技能\n---\n\n正文内容\n",
      },
      { name: "my-skill/references/a.md", data: "ref a" },
    ]);

    const parsed = parseSkillArchive(zip, "ignored-filename.zip");
    // Falls back to stripped top-level dir name when frontmatter omits name.
    expect(parsed.suggestedName).toBe("my-skill");
    expect(parsed.description).toBe("目录技能");
    expect(parsed.files.map((f) => f.relPath)).toEqual(["references/a.md"]);
  });

  it("rejects invalid formats, corrupt zips, missing SKILL.md, and oversize uploads", () => {
    expect(() => parseSkillArchive(Buffer.from("hi"), "skill.tar.gz")).toThrow(
      /仅支持上传 \.zip 或 \.skill/,
    );
    expect(() => parseSkillArchive(Buffer.from("not-a-zip"), "skill.zip")).toThrow(/无效的 ZIP/);

    const missingSkillMd = makeZip([{ name: "references/guide.md", data: "hello" }]);
    expect(() => parseSkillArchive(missingSkillMd, "no-skill.zip")).toThrow(/缺少 SKILL\.md/);

    const oversize = Buffer.alloc(SKILL_MAX_UPLOAD_BYTES + 1);
    expect(() => parseSkillArchive(oversize, "big.zip")).toThrow(/超过 5 MB/);
  });

  it("rejects path traversal, symlinks, case-insensitive duplicates, and oversized SKILL.md/files", () => {
    const traversal = makeZip([
      { name: "SKILL.md", data: "ok" },
      { name: "../escape.txt", data: "evil" },
    ]);
    expect(() => parseSkillArchive(traversal, "traversal.zip")).toThrow(/路径穿越/);

    const symlink = makeZip([
      { name: "SKILL.md", data: "ok" },
      {
        name: "scripts/link.sh",
        data: "/etc/passwd",
        externalAttr: (0o120777 << 16) >>> 0,
      },
    ]);
    expect(() => parseSkillArchive(symlink, "symlink.zip")).toThrow(/符号链接/);

    const caseCollision = makeZip([
      { name: "SKILL.md", data: "ok" },
      { name: "references/Guide.md", data: "a" },
      { name: "references/guide.md", data: "b" },
    ]);
    expect(() => parseSkillArchive(caseCollision, "dup.zip")).toThrow(/大小写冲突/);

    const longSkillMd = makeZip([
      { name: "SKILL.md", data: "x".repeat(SKILL_MAX_CONTENT_LENGTH + 1) },
    ]);
    expect(() => parseSkillArchive(longSkillMd, "long.zip")).toThrow(/references\//);

    const bigAux = makeZip([
      { name: "SKILL.md", data: "ok" },
      { name: "references/huge.txt", data: Buffer.alloc(SKILL_MAX_SINGLE_FILE_BYTES + 1, 65) },
    ]);
    expect(() => parseSkillArchive(bigAux, "big-aux.zip")).toThrow(/2 MB 上限/);

    const tooManyFiles = makeZip([
      { name: "SKILL.md", data: "ok" },
      ...Array.from({ length: SKILL_MAX_FILES + 1 }, (_, i) => ({
        name: `references/f-${i}.md`,
        data: "x",
      })),
    ]);
    expect(() => parseSkillArchive(tooManyFiles, "many.zip")).toThrow(/附带文件数量超过上限/);
  });
});
