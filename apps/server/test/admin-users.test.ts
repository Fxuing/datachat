import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertDatasource } from "../src/db/repositories/datasources.js";
import { insertUser } from "../src/db/repositories/users.js";
import {
  createDepartment,
  setUserDepartments,
  updateDepartment,
} from "../src/db/repositories/departments.js";
import { createRole, setUserRoles } from "../src/db/repositories/roles.js";
import { queryAudit } from "../src/db/schema.js";
import { hashPassword } from "../src/auth/password.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { parseUserImportBuffer } from "../src/services/user-import.js";
import { testConfig } from "./helpers/config.js";

const config = testConfig;

const DS_ID = "11111111-1111-4111-8111-111111111111";

let db: Db;
let adminId: string;
let adminCookie: string;
let userCookie: string;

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
  insertDatasource(db, {
    id: DS_ID,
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

describe("admin users", () => {
  it("lists users for admin only", async () => {
    const a = await app();
    const ok = await a.inject({
      method: "GET",
      url: "/api/admin/users",
      cookies: { dc_session: adminCookie },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().users).toHaveLength(2);
    expect(JSON.stringify(ok.json())).not.toContain("passwordHash");

    const denied = await a.inject({
      method: "GET",
      url: "/api/admin/users",
      cookies: { dc_session: userCookie },
    });
    expect(denied.statusCode).toBe(403);
    await a.close();
  });

  it("creates a user and replaces grants", async () => {
    const a = await app();
    const created = await a.inject({
      method: "POST",
      url: "/api/admin/users",
      cookies: { dc_session: adminCookie },
      payload: { username: "carol", password: "carol-pass-123", role: "user" },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().user.id;

    // Usernames are normalized, so a case variant is a conflict.
    const duplicate = await a.inject({
      method: "POST",
      url: "/api/admin/users",
      cookies: { dc_session: adminCookie },
      payload: { username: "CAROL", password: "carol-pass-123" },
    });
    expect(duplicate.statusCode).toBe(409);

    const sales = createDepartment(db, { name: "销售部", code: "sales" });
    const east = createDepartment(db, { name: "华东区", code: "east", parentId: sales.id });
    setUserDepartments(db, id, [east.id]);

    const granted = await a.inject({
      method: "PUT",
      url: `/api/admin/datasources/${DS_ID}/grants`,
      cookies: { dc_session: adminCookie },
      payload: { userIds: [id], departmentIds: [sales.id] },
    });
    expect(granted.statusCode).toBe(200);

    const list = await a.inject({
      method: "GET",
      url: `/api/admin/datasources/${DS_ID}/grants`,
      cookies: { dc_session: adminCookie },
    });
    expect(list.json()).toEqual({
      userIds: [id],
      departmentIds: [sales.id],
      inheritedUsers: { [id]: ["销售部"] },
    });
    const actions = db.select().from(queryAudit).all().map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["user_create", "grant_update"]));
    await a.close();
  });

  it("lets an admin edit themselves but not demote, disable, or lock out", async () => {
    const a = await app();

    const demote = await a.inject({
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      cookies: { dc_session: adminCookie },
      payload: { role: "user" },
    });
    expect(demote.statusCode).toBe(409);

    const disable = await a.inject({
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      cookies: { dc_session: adminCookie },
      payload: { status: "disabled" },
    });
    expect(disable.statusCode).toBe(409);

    const renameAndReset = await a.inject({
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      cookies: { dc_session: adminCookie },
      payload: { displayName: "Root Admin", password: "new-root-pass" },
    });
    expect(renameAndReset.statusCode).toBe(200);
    expect(renameAndReset.json().user.displayName).toBe("Root Admin");
    expect(JSON.stringify(renameAndReset.json())).not.toContain("passwordHash");

    const login = await a.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "root", password: "new-root-pass" },
    });
    expect(login.statusCode).toBe(200);
    await a.close();
  });

  it("keeps at least one active admin", async () => {
    const a = await app();
    const created = await a.inject({
      method: "POST",
      url: "/api/admin/users",
      cookies: { dc_session: adminCookie },
      payload: { username: "dave", password: "dave-pass-123", role: "admin" },
    });
    expect(created.statusCode).toBe(201);
    const daveId = created.json().user.id;
    const daveCookie = await createSessionSigner(config.appSecret).sign({
      sub: daveId,
      username: "dave",
      role: "admin",
    });

    const demoteDave = await a.inject({
      method: "PATCH",
      url: `/api/admin/users/${daveId}`,
      cookies: { dc_session: adminCookie },
      payload: { role: "user" },
    });
    expect(demoteDave.statusCode).toBe(200);

    // Dave's token still claims admin, but the guard reloads the DB role and
    // rejects the demoted session before the route runs.
    const demoteRoot = await a.inject({
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      cookies: { dc_session: daveCookie },
      payload: { role: "user" },
    });
    expect(demoteRoot.statusCode).toBe(403);
    expect(demoteRoot.json().error.code).toBe("PERMISSION_DENIED");
    await a.close();
  });

  it("resets another user's password, invalidates their active session, and audits without secrets", async () => {
    const a = await app();

    // Verify bob's existing session works before reset.
    const beforeMe = await a.inject({
      method: "GET",
      url: "/api/auth/me",
      cookies: { dc_session: userCookie },
    });
    expect(beforeMe.statusCode).toBe(200);
    const bobId = beforeMe.json().user.id as string;

    // Non-admin cannot reset passwords.
    const forbidden = await a.inject({
      method: "POST",
      url: `/api/admin/users/${bobId}/reset-password`,
      cookies: { dc_session: userCookie },
      payload: {},
    });
    expect(forbidden.statusCode).toBe(403);

    // Admin cannot reset self via this endpoint.
    const selfReset = await a.inject({
      method: "POST",
      url: `/api/admin/users/${adminId}/reset-password`,
      cookies: { dc_session: adminCookie },
      payload: {},
    });
    expect(selfReset.statusCode).toBe(409);

    // Auto-generated temporary password.
    const autoReset = await a.inject({
      method: "POST",
      url: `/api/admin/users/${bobId}/reset-password`,
      cookies: { dc_session: adminCookie },
      payload: {},
    });
    expect(autoReset.statusCode).toBe(200);
    const tempPass = autoReset.json().temporaryPassword as string;
    expect(tempPass.length).toBeGreaterThanOrEqual(8);
    expect(autoReset.json().generated).toBe(true);

    // Bob's old session is immediately rejected.
    const afterResetMe = await a.inject({
      method: "GET",
      url: "/api/auth/me",
      cookies: { dc_session: userCookie },
    });
    expect(afterResetMe.statusCode).toBe(401);

    // Bob can log in with the temporary password; old password fails.
    const oldLogin = await a.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "bob", password: "user-pass" },
    });
    expect(oldLogin.statusCode).toBe(401);

    const tempLogin = await a.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "bob", password: tempPass },
    });
    expect(tempLogin.statusCode).toBe(200);
    const bobNewCookie = tempLogin.cookies[0]!.value;

    // PATCH password also invalidates the session.
    const patchReset = await a.inject({
      method: "PATCH",
      url: `/api/admin/users/${bobId}`,
      cookies: { dc_session: adminCookie },
      payload: { password: "handover-pass-999" },
    });
    expect(patchReset.statusCode).toBe(200);

    const afterPatchMe = await a.inject({
      method: "GET",
      url: "/api/auth/me",
      cookies: { dc_session: bobNewCookie },
    });
    expect(afterPatchMe.statusCode).toBe(401);

    const auditDump = JSON.stringify(db.select().from(queryAudit).all());
    expect(auditDump).not.toContain(tempPass);
    expect(auditDump).not.toContain("handover-pass-999");
    await a.close();
  });

  it("batch imports users from CSV and XLSX with roles, departments, skips, and row errors", async () => {
    const a = await app();
    createDepartment(db, { name: "销售部", code: "SALES" });

    const csvBody = [
      "\uFEFF用户名,显示名称,初始密码,系统角色,功能角色,部门编码",
      "alice,Alice,,user,成员,SALES",
      "BOB,Duplicate Bob,pass12345,user,成员,SALES",
      "x,Too Short,pass12345,user,成员,SALES",
      "eve,Eve,short,user,成员,SALES",
      "frank,Frank,frank-pass-123,user,不存在的角色,SALES",
    ].join("\n");

    const boundary = "----datachatTestBoundary";
    const multipartPayload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="users.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      Buffer.from(csvBody, "utf8"),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const forbidden = await a.inject({
      method: "POST",
      url: "/api/admin/users/import",
      cookies: { dc_session: userCookie },
      payload: { csv: csvBody },
    });
    expect(forbidden.statusCode).toBe(403);

    const csvRes = await a.inject({
      method: "POST",
      url: "/api/admin/users/import",
      cookies: { dc_session: adminCookie },
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: multipartPayload,
    });
    expect(csvRes.statusCode).toBe(200);
    const csvJson = csvRes.json();
    expect(csvJson.summary).toEqual({ total: 5, created: 1, skipped: 1, failed: 3 });
    expect(csvJson.created[0]).toMatchObject({
      row: 2,
      username: "alice",
      displayName: "Alice",
      departments: ["销售部"],
      passwordGenerated: true,
    });
    expect(csvJson.skipped).toEqual([{ row: 3, username: "bob", reason: "用户名已存在" }]);
    expect(csvJson.errors).toHaveLength(3);

    // Imported user with auto-generated password can log in immediately.
    const aliceLogin = await a.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: csvJson.created[0].initialPassword },
    });
    expect(aliceLogin.statusCode).toBe(200);

    // Also test .xlsx upload with defaultPassword.
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Users");
    sheet.addRow(["username", "display_name", "departments"]);
    sheet.addRow(["grace", "Grace", "SALES"]);
    const xlsxBuffer = Buffer.from(await wb.xlsx.writeBuffer());
    const xlsxBoundary = "----datachatXlsxBoundary";
    const xlsxPayload = Buffer.concat([
      Buffer.from(
        `--${xlsxBoundary}\r\nContent-Disposition: form-data; name="defaultPassword"\r\n\r\nBatchDefault123\r\n` +
          `--${xlsxBoundary}\r\nContent-Disposition: form-data; name="file"; filename="users.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`,
      ),
      xlsxBuffer,
      Buffer.from(`\r\n--${xlsxBoundary}--\r\n`),
    ]);

    const xlsxRes = await a.inject({
      method: "POST",
      url: "/api/admin/users/import",
      cookies: { dc_session: adminCookie },
      headers: { "content-type": `multipart/form-data; boundary=${xlsxBoundary}` },
      payload: xlsxPayload,
    });
    expect(xlsxRes.statusCode).toBe(200);
    expect(xlsxRes.json().summary).toEqual({ total: 1, created: 1, skipped: 0, failed: 0 });
    expect(xlsxRes.json().created[0]).toMatchObject({
      username: "grace",
      initialPassword: "BatchDefault123",
      passwordGenerated: false,
    });

    const graceLogin = await a.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "grace", password: "BatchDefault123" },
    });
    expect(graceLogin.statusCode).toBe(200);

    const auditDump = JSON.stringify(db.select().from(queryAudit).all());
    expect(auditDump).not.toContain("BatchDefault123");
    expect(auditDump).not.toContain(csvJson.created[0].initialPassword);
    await a.close();
  });

  it("generates a dynamic .xlsx import template with live dropdowns and round-trips through import", async () => {
    const a = await app();
    createRole(db, { name: "分析师", description: "查看报表", permissions: ["chat.use"] });
    const sales = createDepartment(db, { name: "销售部", code: "SALES", sortOrder: 1 });
    createDepartment(db, { name: "华东区", code: "EAST", parentId: sales.id, sortOrder: 1 });
    createDepartment(db, { name: "行政、人事部", code: "HR", sortOrder: 2 });
    const archived = createDepartment(db, { name: "已归档部", code: "OLD", sortOrder: 3 });
    updateDepartment(db, archived.id, { status: "archived" });

    // Non-admin user without admin.users is denied.
    const denied = await a.inject({
      method: "GET",
      url: "/api/admin/users/import-template",
      cookies: { dc_session: userCookie },
    });
    expect(denied.statusCode).toBe(403);

    // Non-admin user with admin.users (without admin.departments) omits the department column and reference list.
    const usersManagerId = randomUUID();
    insertUser(db, {
      id: usersManagerId,
      username: "user_mgr",
      passwordHash: await hashPassword("mgr-pass-123"),
      role: "user",
      createdAt: Date.now(),
    });
    const userAdminRole = createRole(db, { name: "用户专员", permissions: ["admin.users"] });
    setUserRoles(db, usersManagerId, [userAdminRole.id]);
    const signer = createSessionSigner(config.appSecret);
    const mgrCookie = await signer.sign({
      sub: usersManagerId,
      username: "user_mgr",
      role: "user",
    });

    const mgrRes = await a.inject({
      method: "GET",
      url: "/api/admin/users/import-template",
      cookies: { dc_session: mgrCookie },
    });
    expect(mgrRes.statusCode).toBe(200);
    const mgrWb = new ExcelJS.Workbook();
    await mgrWb.xlsx.load(Uint8Array.from(mgrRes.rawPayload).buffer);
    const mgrImportSheet = mgrWb.getWorksheet("用户导入")!;
    expect(mgrImportSheet.rowCount).toBe(3);
    expect(mgrImportSheet.getRow(1).values).toEqual([
      undefined,
      "用户名",
      "显示名称",
      "初始密码",
      "系统角色",
      "功能角色",
    ]);
    expect(mgrImportSheet.getRow(2).values).toEqual([
      undefined,
      "zhangsan",
      "张三",
      "",
      "普通用户",
      "成员",
    ]);
    const mgrRefText = mgrWb
      .getWorksheet("选项参考")!
      .getSheetValues()
      .flat()
      .filter(Boolean)
      .join(" ");
    expect(mgrRefText).not.toContain("SALES");
    expect(mgrRefText).not.toContain("销售部");

    // Admin downloads the full template.
    const res = await a.inject({
      method: "GET",
      url: "/api/admin/users/import-template",
      cookies: { dc_session: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(res.headers["content-disposition"]).toContain("datachat-users-template.xlsx");
    expect(res.headers["cache-control"]).toBe("no-store");

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Uint8Array.from(res.rawPayload).buffer);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(["用户导入", "选项参考", "填写说明"]);

    const importSheet = wb.getWorksheet("用户导入")!;
    expect(importSheet.rowCount).toBe(3);
    expect(importSheet.getRow(1).values).toEqual([
      undefined,
      "用户名",
      "显示名称",
      "初始密码",
      "系统角色",
      "功能角色",
      "部门编码",
    ]);
    expect(importSheet.getRow(2).values).toEqual([
      undefined,
      "zhangsan",
      "张三",
      "",
      "普通用户",
      "成员",
      "SALES - 销售部",
    ]);
    expect(importSheet.getRow(3).values).toEqual([
      undefined,
      "lisi",
      "李四",
      "InitPass123",
      "普通用户",
      "成员;分析师",
      "EAST - 销售部 / 华东区",
    ]);

    const refSheet = wb.getWorksheet("选项参考")!;
    expect(refSheet.getCell("A2").value).toBe("普通用户");
    expect(refSheet.getCell("A3").value).toBe("系统管理员");
    const roleColValues = [
      refSheet.getCell("C2").value,
      refSheet.getCell("C3").value,
      refSheet.getCell("C4").value,
    ];
    expect(roleColValues[0]).toBe("成员");
    expect(roleColValues).toContain("分析师");
    const deptColValues = [
      refSheet.getCell("E2").value,
      refSheet.getCell("E3").value,
      refSheet.getCell("E4").value,
    ];
    expect(deptColValues).toEqual([
      "SALES - 销售部",
      "EAST - 销售部 / 华东区",
      "HR - 行政、人事部",
    ]);
    expect(
      refSheet
        .getSheetValues()
        .flat()
        .filter(Boolean)
        .join(" "),
    ).not.toContain("OLD");

    for (const row of [2, 201]) {
      const sysDv = importSheet.getCell(`D${row}`).dataValidation;
      expect(sysDv).toMatchObject({
        type: "list",
        formulae: ["'选项参考'!$A$2:$A$3"],
      });

      const roleDv = importSheet.getCell(`E${row}`).dataValidation;
      expect(roleDv).toMatchObject({
        type: "list",
        formulae: ["'选项参考'!$C$2:$C$4"],
      });
      expect(roleDv.showErrorMessage).toBeFalsy();

      const deptDv = importSheet.getCell(`F${row}`).dataValidation;
      expect(deptDv).toMatchObject({
        type: "list",
        formulae: ["'选项参考'!$E$2:$E$4"],
      });
      expect(deptDv.showErrorMessage).toBeFalsy();
    }

    // Round-trip: fill the downloaded template using exact dropdown labels (including `、` inside a dept name).
    importSheet.addRow([
      "dropdown_admin",
      "Dropdown Admin",
      "AdminPass123",
      "系统管理员",
      "成员;分析师",
      "SALES - 销售部;EAST - 销售部 / 华东区",
    ]);
    importSheet.addRow([
      "dropdown_hr",
      "HR User",
      "HrPass1234",
      "普通用户",
      "成员",
      "HR - 行政、人事部",
    ]);
    const filledBuffer = Buffer.from(await wb.xlsx.writeBuffer());
    const boundary = "----datachatTemplateRoundTrip";
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="filled.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`,
      ),
      filledBuffer,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const importRes = await a.inject({
      method: "POST",
      url: "/api/admin/users/import",
      cookies: { dc_session: adminCookie },
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(importRes.statusCode).toBe(200);
    const importJson = importRes.json();
    expect(importJson.summary).toEqual({ total: 4, created: 4, skipped: 0, failed: 0 });
    const createdByUsername = new Map(
      (importJson.created as Array<Record<string, unknown>>).map((row) => [row.username, row]),
    );
    expect(createdByUsername.get("zhangsan")).toMatchObject({
      username: "zhangsan",
      role: "user",
      roles: ["成员"],
      departments: ["销售部"],
      passwordGenerated: true,
    });
    expect(createdByUsername.get("lisi")).toMatchObject({
      username: "lisi",
      role: "user",
      roles: ["成员", "分析师"],
      departments: ["华东区"],
      passwordGenerated: false,
    });
    expect(createdByUsername.get("dropdown_admin")).toMatchObject({
      username: "dropdown_admin",
      role: "admin",
      roles: ["成员", "分析师"],
      departments: ["销售部", "华东区"],
    });
    expect(createdByUsername.get("dropdown_hr")).toMatchObject({
      username: "dropdown_hr",
      role: "user",
      roles: ["成员"],
      departments: ["行政、人事部"],
    });

    await a.close();
  });

  it("omits department list validation when no active departments exist", async () => {
    const a = await app();
    const res = await a.inject({
      method: "GET",
      url: "/api/admin/users/import-template",
      cookies: { dc_session: adminCookie },
    });
    expect(res.statusCode).toBe(200);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Uint8Array.from(res.rawPayload).buffer);
    const importSheet = wb.getWorksheet("用户导入")!;
    expect(importSheet.rowCount).toBe(3);
    expect(importSheet.getCell("F2").value).toBe("");
    expect(importSheet.getCell("F3").value).toBe("");
    expect(importSheet.getCell("D2").dataValidation?.type).toBe("list");
    expect(importSheet.getCell("E2").dataValidation?.type).toBe("list");
    expect(importSheet.getCell("F2").dataValidation).toBeUndefined();
    expect(wb.getWorksheet("选项参考")!.getCell("E2").value).toContain("暂无启用部门");
    await a.close();
  });

  it("parses user import .xlsx files that contain embedded chart drawing XML", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("用户导入");
    ws.addRow(["用户名", "姓名", "初始密码", "系统角色"]);
    ws.addRow(["chart_user", "Chart User", "Pass1234", "普通用户"]);
    const rawBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const zip = await JSZip.loadAsync(rawBuf);
    zip.file(
      "xl/charts/chart1.xml",
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"></c:chartSpace>`,
    );
    zip.file(
      "xl/drawings/drawing1.xml",
      `<wsDr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><oneCellAnchor><from><col>0</col><colOff>0</colOff><row>3</row><rowOff>0</rowOff></from><ext cx="10" cy="10"/><graphicFrame><nvGraphicFramePr><cNvPr id="1" name="Chart 1"/><cNvGraphicFramePr/></nvGraphicFramePr><xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></graphicFrame><clientData/></oneCellAnchor></wsDr>`,
    );
    zip.file(
      "xl/drawings/_rels/drawing1.xml.rels",
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="/xl/charts/chart1.xml" Id="rId1"/></Relationships>`,
    );
    zip.file(
      "xl/worksheets/_rels/sheet1.xml.rels",
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="/xl/drawings/drawing1.xml" Id="rId1"/></Relationships>`,
    );
    const s1 = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    zip.file(
      "xl/worksheets/sheet1.xml",
      s1.replace(
        "</worksheet>",
        `<drawing xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></worksheet>`,
      ),
    );
    const patchedBuf = await zip.generateAsync({ type: "nodebuffer" });

    const rows = await parseUserImportBuffer("users-with-chart.xlsx", patchedBuf);
    expect(rows).toEqual([
      ["用户名", "姓名", "初始密码", "系统角色"],
      ["chart_user", "Chart User", "Pass1234", "普通用户"],
    ]);
  });
});
