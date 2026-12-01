import { randomUUID } from "node:crypto";
import zlib from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { buildApp } from "../src/app.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertUser } from "../src/db/repositories/users.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { queryAudit, skillFiles, skills } from "../src/db/schema.js";
import { hashPassword } from "../src/auth/password.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { testConfig } from "./helpers/config.js";

const config = testConfig;

let db: Db;
let adminId: string;
let adminCookie: string;
let userCookie: string;
let datasourceId: string;

beforeEach(async () => {
  const handle = createDb(":memory:");
  db = handle.db;
  migrateDb(db);
  adminId = randomUUID();
  const userId = randomUUID();
  insertUser(db, {
    id: adminId,
    username: "root",
    passwordHash: await hashPassword("admin-pass"),
    role: "admin",
    createdAt: Date.now(),
  });
  insertUser(db, {
    id: userId,
    username: "bob",
    passwordHash: await hashPassword("user-pass"),
    role: "user",
    createdAt: Date.now(),
  });
  datasourceId = randomUUID();
  insertDatasource(db, {
    id: datasourceId,
    name: "demo",
    type: "mysql",
    host: "127.0.0.1",
    port: 3306,
    database: "demo",
    username: "demo",
    passwordCipher: "cipher",
    createdBy: adminId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  const signer = createSessionSigner(config.appSecret);
  adminCookie = await signer.sign({ sub: adminId, username: "root", role: "admin" });
  userCookie = await signer.sign({ sub: userId, username: "bob", role: "user" });
});

function app() {
  return buildApp({ config, db, enableRateLimit: false });
}

const validSkill = {
  name: "sales-rules",
  description: "销售口径",
  content: "---\nname: stale-name\ndescription: stale description\n---\n\n按月份统计订单金额。\n",
  scope: "global" as const,
};

describe("admin skills", () => {
  it("lists skills for admins only, without content", async () => {
    const a = await app();
    await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: validSkill,
    });

    const list = await a.inject({
      method: "GET",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
    });
    expect(list.statusCode).toBe(200);
    const [skill] = list.json().skills;
    expect(skill).toMatchObject({
      name: "sales-rules",
      description: "销售口径",
      scope: "global",
      datasourceId: null,
      enabled: true,
    });
    expect(skill.content).toBeUndefined();
    expect(JSON.stringify(list.json())).not.toContain("按月份统计订单金额");

    const denied = await a.inject({
      method: "GET",
      url: "/api/admin/skills",
      cookies: { dc_session: userCookie },
    });
    expect(denied.statusCode).toBe(403);
    await a.close();
  });

  it("returns stored raw content when a skill row cannot be parsed", async () => {
    const a = await app();
    const id = randomUUID();
    const content = "---\nname: broken\nbody without terminator";
    db.insert(skills)
      .values({
        id,
        scope: "global",
        datasourceId: null,
        name: "broken",
        description: "损坏的技能",
        content,
        enabled: 1,
        updatedBy: adminId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .run();

    const response = await a.inject({
      method: "GET",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().skill).toMatchObject({
      id,
      name: "broken",
      content,
      contentInvalid: true,
    });
    await a.close();
  });

  it("validates the input matrix", async () => {
    const a = await app();
    const cases: Array<{ name: string; payload: Record<string, unknown> }> = [
      { name: "uppercase name", payload: { ...validSkill, name: "Sales-Rules" } },
      { name: "single char name", payload: { ...validSkill, name: "a" } },
      { name: "name with underscore", payload: { ...validSkill, name: "sales_rules" } },
      { name: "empty description", payload: { ...validSkill, description: "   " } },
      { name: "long description", payload: { ...validSkill, description: "d".repeat(501) } },
      { name: "empty content", payload: { ...validSkill, content: "" } },
      { name: "long content", payload: { ...validSkill, content: "c".repeat(20_001) } },
      { name: "invalid scope", payload: { ...validSkill, scope: "team" } },
      {
        name: "global with datasource",
        payload: { ...validSkill, datasourceId },
      },
      {
        name: "datasource without id",
        payload: { ...validSkill, scope: "datasource" },
      },
      {
        name: "datasource unknown id",
        payload: { ...validSkill, scope: "datasource", datasourceId: randomUUID() },
      },
      {
        name: "malformed frontmatter",
        payload: { ...validSkill, content: "---\nname: broken\n\nno closing fence" },
      },
    ];

    for (const testCase of cases) {
      const response = await a.inject({
        method: "POST",
        url: "/api/admin/skills",
        cookies: { dc_session: adminCookie },
        payload: testCase.payload,
      });
      expect(response.statusCode, testCase.name).toBe(400);
      expect(response.json().error.code, testCase.name).toBe("VALIDATION");
    }
    expect(db.select().from(skills).all()).toHaveLength(0);
    await a.close();
  });

  it("creates a skill and rewrites mismatched frontmatter", async () => {
    const a = await app();
    const created = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: validSkill,
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().skill.id;

    const detail = await a.inject({
      method: "GET",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
    });
    expect(detail.statusCode).toBe(200);
    const content = detail.json().skill.content as string;
    const parsed = parseFrontmatter<{ name: string; description: string }>(content);
    expect(parsed.frontmatter.name).toBe("sales-rules");
    expect(parsed.frontmatter.description).toBe("销售口径");
    expect(parsed.body).toBe("按月份统计订单金额。");
    expect(content).not.toContain("stale-name");

    // Bare bodies are accepted and get a frontmatter block prepended.
    const bare = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: { ...validSkill, name: "bare-body", content: "只有正文" },
    });
    expect(bare.statusCode).toBe(201);
    expect(bare.json().skill.content).toContain('name: "bare-body"');
    expect(bare.json().skill.content).toContain("只有正文");
    await a.close();
  });

  it("enforces name uniqueness per scope and datasource", async () => {
    const a = await app();
    const first = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: validSkill,
    });
    expect(first.statusCode).toBe(201);

    const duplicate = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: validSkill,
    });
    expect(duplicate.statusCode).toBe(409);

    // A datasource-scoped skill may override a global name.
    const override = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: { ...validSkill, scope: "datasource", datasourceId },
    });
    expect(override.statusCode).toBe(201);

    const duplicateOverride = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: { ...validSkill, scope: "datasource", datasourceId },
    });
    expect(duplicateOverride.statusCode).toBe(409);
    await a.close();
  });

  it("updates a skill, rewrites frontmatter and supports scope switches", async () => {
    const a = await app();
    const created = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: validSkill,
    });
    const id = created.json().skill.id;

    const renamed = await a.inject({
      method: "PATCH",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
      payload: { name: "sales-rules-v2", description: "新口径", enabled: false },
    });
    expect(renamed.statusCode).toBe(200);
    const renamedSkill = renamed.json().skill;
    expect(renamedSkill.name).toBe("sales-rules-v2");
    expect(renamedSkill.enabled).toBe(false);
    const parsed = parseFrontmatter<{ name: string; description: string }>(
      renamedSkill.content as string,
    );
    expect(parsed.frontmatter.name).toBe("sales-rules-v2");
    expect(parsed.frontmatter.description).toBe("新口径");
    expect(parsed.body).toBe("按月份统计订单金额。");

    const scoped = await a.inject({
      method: "PATCH",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
      payload: { scope: "datasource", datasourceId },
    });
    expect(scoped.statusCode).toBe(200);
    expect(scoped.json().skill.datasourceId).toBe(datasourceId);

    const global = await a.inject({
      method: "PATCH",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
      payload: { scope: "global", datasourceId: null },
    });
    expect(global.statusCode).toBe(200);
    expect(global.json().skill.datasourceId).toBeNull();

    const missing = await a.inject({
      method: "PATCH",
      url: `/api/admin/skills/${randomUUID()}`,
      cookies: { dc_session: adminCookie },
      payload: { description: "x" },
    });
    expect(missing.statusCode).toBe(404);

    const invalidSwitch = await a.inject({
      method: "PATCH",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
      payload: { scope: "datasource" },
    });
    expect(invalidSwitch.statusCode).toBe(400);
    await a.close();
  });

  it("deletes a skill and reports unknown ids", async () => {
    const a = await app();
    const created = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: validSkill,
    });
    const id = created.json().skill.id;

    const deleted = await a.inject({
      method: "DELETE",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
    });
    expect(deleted.statusCode).toBe(200);
    expect(db.select().from(skills).all()).toHaveLength(0);

    const again = await a.inject({
      method: "DELETE",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
    });
    expect(again.statusCode).toBe(404);
    await a.close();
  });

  it("seeds built-in skills idempotently and returns counts", async () => {
    const a = await app();
    const first = await a.inject({
      method: "POST",
      url: "/api/admin/skills/seed",
      cookies: { dc_session: adminCookie },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ imported: 3, skipped: 0 });
    expect(db.select().from(skills).all()).toHaveLength(3);

    const second = await a.inject({
      method: "POST",
      url: "/api/admin/skills/seed",
      cookies: { dc_session: adminCookie },
    });
    expect(second.json()).toEqual({ imported: 0, skipped: 3 });
    expect(db.select().from(skills).all()).toHaveLength(3);

    const denied = await a.inject({
      method: "POST",
      url: "/api/admin/skills/seed",
      cookies: { dc_session: userCookie },
    });
    expect(denied.statusCode).toBe(403);
    await a.close();
  });

  it("audits skill changes without storing content", async () => {
    const a = await app();
    const created = await a.inject({
      method: "POST",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
      payload: validSkill,
    });
    const id = created.json().skill.id;
    await a.inject({
      method: "PATCH",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
      payload: { enabled: false },
    });
    await a.inject({
      method: "DELETE",
      url: `/api/admin/skills/${id}`,
      cookies: { dc_session: adminCookie },
    });

    const rows = db
      .select()
      .from(queryAudit)
      .all()
      .filter((row) => row.action === "skill_change");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const detail = JSON.parse(row.detailJson ?? "{}") as Record<string, unknown>;
      expect(detail).toMatchObject({ name: "sales-rules", scope: "global" });
      expect(detail).not.toHaveProperty("content");
      expect(row.sqlText).toBe("");
    }
    expect(JSON.parse(rows[0]!.detailJson!)).toEqual({
      name: "sales-rules",
      scope: "global",
      enabled: true,
      ip: expect.any(String),
    });
    await a.close();
  });

  function makeZip(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.name, "utf8");
      const raw = Buffer.isBuffer(entry.content)
        ? entry.content
        : Buffer.from(entry.content, "utf8");
      const compressed = zlib.deflateRawSync(raw);

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(8, 8);
      local.writeUInt32LE(compressed.length, 18);
      local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      localParts.push(local, nameBuf, compressed);

      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(0x031e, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(8, 10);
      central.writeUInt32LE(compressed.length, 20);
      central.writeUInt32LE(raw.length, 24);
      central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      centralParts.push(central, nameBuf);

      offset += local.length + nameBuf.length + compressed.length;
    }

    const centralDir = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, centralDir, eocd]);
  }

  function makeMultipart(
    fileName: string,
    content: Buffer | string,
    extraFields: Record<string, string> = {},
    fieldsAfterFile = false,
  ): { payload: Buffer; headers: Record<string, string> } {
    const boundary = `----DataChatSkillTest${randomUUID().replace(/-/g, "")}`;
    const chunks: Buffer[] = [];
    const appendFields = () => {
      for (const [k, v] of Object.entries(extraFields)) {
        chunks.push(
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
            "utf8",
          ),
        );
      }
    };
    if (!fieldsAfterFile) appendFields();
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        "utf8",
      ),
    );
    chunks.push(Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8"));
    chunks.push(Buffer.from("\r\n", "utf8"));
    if (fieldsAfterFile) appendFields();
    chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
    return {
      payload: Buffer.concat(chunks),
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    };
  }

  it("previews and imports a multi-file .skill package, handles conflicts and atomic replace", async () => {
    const a = await app();
    const zipV1 = makeZip([
      {
        name: "cohort-pack/SKILL.md",
        content: "---\nname: cohort-pack\ndescription: 留存分析规范\n---\n\n# 留存分析\n",
      },
      { name: "cohort-pack/references/metrics.md", content: "留存公式内容" },
      { name: "cohort-pack/scripts/cohort.py", content: "print('cohort')\n" },
      { name: "cohort-pack/assets/sample.bin", content: Buffer.from([0x00, 0x01, 0x02]) },
    ]);

    const denied = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import/preview",
      cookies: { dc_session: userCookie },
      ...makeMultipart("cohort-pack.skill", zipV1),
    });
    expect(denied.statusCode).toBe(403);

    const preview = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import/preview",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("cohort-pack.skill", zipV1),
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().preview).toMatchObject({
      name: "cohort-pack",
      nameValid: true,
      description: "留存分析规范",
      fileCount: 3,
      scriptCount: 1,
      existingConflicts: [],
    });
    expect(preview.json().preview.warnings).toHaveLength(2);
    const previewFiles = preview.json().preview.files as Array<{
      path: string;
      previewContent: string | null;
      previewTruncated: boolean;
    }>;
    expect(previewFiles.find((f) => f.path === "references/metrics.md")).toMatchObject({
      previewContent: "留存公式内容",
      previewTruncated: false,
    });
    expect(previewFiles.find((f) => f.path === "scripts/cohort.py")).toMatchObject({
      previewContent: "print('cohort')\n",
      previewTruncated: false,
    });
    expect(previewFiles.find((f) => f.path === "assets/sample.bin")).toMatchObject({
      previewContent: null,
      previewTruncated: false,
    });

    const bad = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import/preview",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("bad.zip", Buffer.from("not-a-zip")),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("INVALID_ARCHIVE");

    // Import as global (send fields AFTER file to verify order independence).
    const imported = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import",
      cookies: { dc_session: adminCookie },
      ...makeMultipart(
        "cohort-pack.skill",
        zipV1,
        { name: "cohort-pack", description: "留存分析规范", scope: "global", enabled: "true" },
        true,
      ),
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.json().replaced).toBe(false);
    expect(imported.json().skill.fileCount).toBe(3);
    expect(imported.json().skill.scriptCount).toBe(1);
    expect(imported.json().skill.files.map((f: { path: string }) => f.path)).toEqual([
      "assets/sample.bin",
      "references/metrics.md",
      "scripts/cohort.py",
    ]);

    // List exposes counts without file or markdown contents.
    const list = await a.inject({
      method: "GET",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().skills[0]).toMatchObject({
      name: "cohort-pack",
      fileCount: 3,
      scriptCount: 1,
    });
    expect(JSON.stringify(list.json())).not.toContain("留存公式内容");

    // Re-preview sees conflict.
    const previewConflict = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import/preview",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("cohort-pack.skill", zipV1),
    });
    expect(previewConflict.json().preview.existingConflicts).toHaveLength(1);

    // Import without replace -> 409 SKILL_ALREADY_EXISTS.
    const conflict = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("cohort-pack.skill", zipV1, { scope: "global" }),
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("SKILL_ALREADY_EXISTS");

    // Import with replace=true replaces SKILL.md and drops old files.
    const zipV2 = makeZip([
      {
        name: "SKILL.md",
        content: "---\nname: cohort-pack\ndescription: 新留存规范\n---\n\n# V2\n",
      },
      { name: "references/v2.md", content: "v2 doc" },
    ]);
    const replaced = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("cohort-pack.zip", zipV2, { scope: "global", replace: "true" }),
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().replaced).toBe(true);
    expect(replaced.json().skill.fileCount).toBe(1);
    expect(replaced.json().skill.files.map((f: { path: string }) => f.path)).toEqual([
      "references/v2.md",
    ]);

    // Also allow datasource-scoped import with same name.
    const dsImport = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("cohort-pack.zip", zipV2, {
        scope: "datasource",
        datasourceId,
      }),
    });
    expect(dsImport.statusCode).toBe(201);

    // Audit records never store file or markdown content.
    const auditRows = db
      .select()
      .from(queryAudit)
      .all()
      .filter((row) => row.action === "skill_change");
    expect(auditRows).toHaveLength(3);
    for (const row of auditRows) {
      expect(row.detailJson).not.toContain("留存公式内容");
      expect(row.detailJson).not.toContain("v2 doc");
    }
    await a.close();
  });

  it("supports auxiliary file CRUD, rejects unsafe/conflicting paths, and cascades delete", async () => {
    const a = await app();
    const zip = makeZip([
      { name: "SKILL.md", content: "---\nname: file-ops\ndescription: 文件测试\n---\n\n# 主体\n" },
      { name: "references/Guide.md", content: "initial guide" },
      { name: "assets/raw.bin", content: Buffer.from([0x00, 0xfe, 0xff]) },
    ]);
    const imported = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("file-ops.zip", zip),
    });
    const skillId = imported.json().skill.id as string;

    // GET text file
    const getText = await a.inject({
      method: "GET",
      url: `/api/admin/skills/${skillId}/files?path=${encodeURIComponent("references/Guide.md")}`,
      cookies: { dc_session: adminCookie },
    });
    expect(getText.statusCode).toBe(200);
    expect(getText.json().file).toMatchObject({
      path: "references/Guide.md",
      isText: true,
      isScript: false,
      content: "initial guide",
      truncated: false,
    });

    // GET binary file returns content: null
    const getBin = await a.inject({
      method: "GET",
      url: `/api/admin/skills/${skillId}/files?path=${encodeURIComponent("assets/raw.bin")}`,
      cookies: { dc_session: adminCookie },
    });
    expect(getBin.statusCode).toBe(200);
    expect(getBin.json().file).toMatchObject({
      path: "assets/raw.bin",
      isText: false,
      content: null,
      truncated: false,
    });

    // PUT creates a new script file and updates existing text file
    const putScript = await a.inject({
      method: "PUT",
      url: `/api/admin/skills/${skillId}/files`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/check.py", content: "print('ok')\n" },
    });
    expect(putScript.statusCode).toBe(200);
    expect(putScript.json().file).toMatchObject({
      path: "scripts/check.py",
      isScript: true,
      content: "print('ok')\n",
    });

    // Rejects SKILL.md, path traversal, and case-insensitive conflict
    const rejectSkillMd = await a.inject({
      method: "PUT",
      url: `/api/admin/skills/${skillId}/files`,
      cookies: { dc_session: adminCookie },
      payload: { path: "SKILL.md", content: "nope" },
    });
    expect(rejectSkillMd.statusCode).toBe(400);

    const rejectTraversal = await a.inject({
      method: "PUT",
      url: `/api/admin/skills/${skillId}/files`,
      cookies: { dc_session: adminCookie },
      payload: { path: "../evil.txt", content: "nope" },
    });
    expect(rejectTraversal.statusCode).toBe(400);

    const caseConflict = await a.inject({
      method: "PUT",
      url: `/api/admin/skills/${skillId}/files`,
      cookies: { dc_session: adminCookie },
      payload: { path: "references/guide.md", content: "conflict" },
    });
    expect(caseConflict.statusCode).toBe(409);

    // Non-admin is denied
    const nonAdmin = await a.inject({
      method: "GET",
      url: `/api/admin/skills/${skillId}/files?path=references/Guide.md`,
      cookies: { dc_session: userCookie },
    });
    expect(nonAdmin.statusCode).toBe(403);

    // DELETE auxiliary file
    const delAux = await a.inject({
      method: "DELETE",
      url: `/api/admin/skills/${skillId}/files?path=${encodeURIComponent("scripts/check.py")}`,
      cookies: { dc_session: adminCookie },
    });
    expect(delAux.statusCode).toBe(200);

    // Deleting skill cascades remaining skill_files
    const delSkill = await a.inject({
      method: "DELETE",
      url: `/api/admin/skills/${skillId}`,
      cookies: { dc_session: adminCookie },
    });
    expect(delSkill.statusCode).toBe(200);
    expect(db.select().from(skillFiles).all()).toHaveLength(0);

    // Audit records never include file content
    const audits = db
      .select()
      .from(queryAudit)
      .all()
      .filter((row) => row.action === "skill_change");
    for (const row of audits) {
      expect(row.detailJson).not.toContain("print('ok')");
      expect(row.detailJson).not.toContain("initial guide");
    }
    await a.close();
  });

  it("approves and revokes Python scripts by sha256, rejects mismatches, and auto-revokes on edit or re-import", async () => {
    const a = await app();
    const zip = makeZip([
      {
        name: "SKILL.md",
        content: "---\nname: script-gov\ndescription: 脚本审核测试\n---\n\n# 治理\n",
      },
      { name: "scripts/calc.py", content: "print('v1')\n" },
      { name: "scripts/note.sh", content: "echo hi\n" },
      { name: "references/doc.md", content: "ref doc" },
    ]);

    const imported = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("script-gov.zip", zip),
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.json().skill.approvedScriptCount).toBe(0);
    const skillId = imported.json().skill.id as string;
    const pyMeta = imported
      .json()
      .skill.files.find((f: { path: string }) => f.path === "scripts/calc.py") as {
      sha256: string;
      approved: boolean;
      executable: boolean;
    };
    expect(pyMeta.executable).toBe(true);
    expect(pyMeta.approved).toBe(false);

    // Non-admin cannot approve
    const forbidden = await a.inject({
      method: "POST",
      url: `/api/admin/skills/${skillId}/files/approve`,
      cookies: { dc_session: userCookie },
      payload: { path: "scripts/calc.py", sha256: pyMeta.sha256 },
    });
    expect(forbidden.statusCode).toBe(403);

    // Non-.py script or references/ cannot be approved
    const nonPy = await a.inject({
      method: "POST",
      url: `/api/admin/skills/${skillId}/files/approve`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/note.sh", sha256: "any" },
    });
    expect(nonPy.statusCode).toBe(400);

    // TOCTOU stale sha256 -> 409 SHA256_MISMATCH
    const mismatch = await a.inject({
      method: "POST",
      url: `/api/admin/skills/${skillId}/files/approve`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/calc.py", sha256: "wrong-sha256" },
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error.code).toBe("SHA256_MISMATCH");

    // Approve with matching sha256
    const approved = await a.inject({
      method: "POST",
      url: `/api/admin/skills/${skillId}/files/approve`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/calc.py", sha256: pyMeta.sha256 },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().file).toMatchObject({
      path: "scripts/calc.py",
      approved: true,
      approvedBy: adminId,
    });

    const listRes = await a.inject({
      method: "GET",
      url: "/api/admin/skills",
      cookies: { dc_session: adminCookie },
    });
    expect(listRes.json().skills[0]).toMatchObject({
      scriptCount: 2,
      approvedScriptCount: 1,
    });

    // Editing the script via PUT automatically revokes approval
    const edited = await a.inject({
      method: "PUT",
      url: `/api/admin/skills/${skillId}/files`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/calc.py", content: "print('v2')\n" },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().file.approved).toBe(false);

    // Re-approve v2 then revoke explicitly
    const v2Sha = edited.json().file.sha256 as string;
    const reApproved = await a.inject({
      method: "POST",
      url: `/api/admin/skills/${skillId}/files/approve`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/calc.py", sha256: v2Sha },
    });
    expect(reApproved.json().file.approved).toBe(true);

    const revoked = await a.inject({
      method: "POST",
      url: `/api/admin/skills/${skillId}/files/revoke`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/calc.py" },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().file.approved).toBe(false);

    // Re-approve, then replace=true re-import clears approval
    await a.inject({
      method: "POST",
      url: `/api/admin/skills/${skillId}/files/approve`,
      cookies: { dc_session: adminCookie },
      payload: { path: "scripts/calc.py", sha256: v2Sha },
    });
    const replaced = await a.inject({
      method: "POST",
      url: "/api/admin/skills/import",
      cookies: { dc_session: adminCookie },
      ...makeMultipart("script-gov.zip", zip, { replace: "true" }),
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().skill.approvedScriptCount).toBe(0);

    await a.close();
  });
});
