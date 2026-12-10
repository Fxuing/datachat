import { randomUUID } from "node:crypto";
import path from "node:path";
import ExcelJS from "exceljs";
import { normalizeUsername, type UserRole } from "@datachat/shared";
import type { Db } from "../db/client.js";
import { generateTemporaryPassword, hashPassword } from "../auth/password.js";
import {
  listDepartments,
  setUserDepartments,
  type DepartmentRow,
} from "../db/repositories/departments.js";
import { listRoles, setUserRoles, type RoleSummary } from "../db/repositories/roles.js";
import {
  DuplicateUsernameError,
  findUserByUsername,
  insertUser,
} from "../db/repositories/users.js";
import {
  evaluateWorkbookFormulas,
  type EvaluatedFormulaCell,
} from "./excel-formula.js";
import { decodeCsvBuffer, loadXlsxWorkbook, parseCsvText } from "./file-import.js";

export const USER_IMPORT_MAX_ROWS = 200;
export const USER_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024;

export class UserImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = "UserImportError";
  }
}

export interface ImportedUserRecord {
  row: number;
  id: string;
  username: string;
  displayName: string | null;
  role: UserRole;
  roles: string[];
  departments: string[];
  initialPassword: string;
  passwordGenerated: boolean;
}

export interface SkippedUserRecord {
  row: number;
  username: string;
  reason: string;
}

export interface FailedUserRecord {
  row: number;
  username?: string;
  reason: string;
}

export interface UserImportResult {
  summary: {
    total: number;
    created: number;
    skipped: number;
    failed: number;
  };
  created: ImportedUserRecord[];
  skipped: SkippedUserRecord[];
  errors: FailedUserRecord[];
}

type ColumnKey = "username" | "displayName" | "password" | "role" | "roles" | "departments";

const SYSTEM_ROLE_OPTIONS = [
  { value: "普通用户", description: "仅拥有所分配功能角色与部门数据权限（默认）" },
  { value: "系统管理员", description: "拥有全部管理与数据权限，不受角色与部门限制" },
] as const;

interface WorksheetWithDataValidations {
  dataValidations?: {
    add(address: string, validation: ExcelJS.DataValidation): void;
  };
}

interface ActiveDepartmentOption {
  dept: DepartmentRow;
  path: string;
  optionLabel: string;
}

const TEMPLATE_HEADER_FILL: ExcelJS.Fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFF1F5F9" },
};

const TEMPLATE_HEADER_FONT: Partial<ExcelJS.Font> = {
  bold: true,
  size: 11,
  color: { argb: "FF0F172A" },
};

const TEMPLATE_HEADER_BORDER: Partial<ExcelJS.Borders> = {
  bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
};

const HEADER_ALIASES: Record<string, ColumnKey> = {
  username: "username",
  用户名: "username",
  账号: "username",
  登录名: "username",
  display_name: "displayName",
  displayname: "displayName",
  显示名称: "displayName",
  姓名: "displayName",
  昵称: "displayName",
  password: "password",
  密码: "password",
  初始密码: "password",
  role: "role",
  系统角色: "role",
  是否管理员: "role",
  管理员: "role",
  roles: "roles",
  角色: "roles",
  功能角色: "roles",
  role_ids: "roles",
  role_names: "roles",
  departments: "departments",
  部门: "departments",
  部门编码: "departments",
  department_codes: "departments",
  department_names: "departments",
};

function formatUtcDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function cellToString(value: unknown, evaluatedCell?: EvaluatedFormulaCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return formatUtcDate(value);
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return (obj.richText as Array<{ text?: string }>)
        .map((part) => part.text ?? "")
        .join("")
        .trim();
    }
    if ("error" in obj) return "";
    if ("result" in obj || "formula" in obj || "sharedFormula" in obj) {
      if (obj.result !== undefined && obj.result !== null) {
        return cellToString(obj.result);
      }
      if (evaluatedCell && !evaluatedCell.isError) {
        return cellToString(evaluatedCell.value);
      }
      return "";
    }
    if ("text" in obj || "hyperlink" in obj) {
      const text = cellToString(obj.text);
      if (text) return text;
      return typeof obj.hyperlink === "string" ? obj.hyperlink.trim() : "";
    }
  }
  return String(value).trim();
}

export function parseUserImportCsvText(text: string): string[][] {
  return parseCsvText(text).map((row) => row.map((cell) => cellToString(cell)));
}

export async function parseUserImportBuffer(fileName: string, buffer: Buffer): Promise<string[][]> {
  if (buffer.length > USER_IMPORT_MAX_FILE_BYTES) {
    throw new UserImportError("FILE_TOO_LARGE", "导入文件不能超过 2 MB", 400);
  }
  const ext = path.extname(fileName.trim()).toLowerCase();
  if (ext === ".csv") {
    return parseUserImportCsvText(decodeCsvBuffer(buffer));
  }
  if (ext === ".xlsx") {
    let workbook: Awaited<ReturnType<typeof loadXlsxWorkbook>>["workbook"];
    try {
      ({ workbook } = await loadXlsxWorkbook(buffer));
    } catch (error) {
      throw new UserImportError(
        "PARSE_ERROR",
        `无法解析 .xlsx 文件：${error instanceof Error ? error.message : String(error)}`,
        400,
      );
    }
    const formulaEval = evaluateWorkbookFormulas(workbook);
    const worksheet = workbook.worksheets.find(
      (sheet) => sheet.state !== "hidden" && sheet.state !== "veryHidden",
    );
    if (!worksheet || worksheet.rowCount <= 0 || worksheet.columnCount <= 0) {
      return [];
    }
    const rows: string[][] = [];
    for (let r = 1; r <= worksheet.rowCount; r += 1) {
      const wsRow = worksheet.getRow(r);
      const rowValues: string[] = [];
      for (let c = 1; c <= worksheet.columnCount; c += 1) {
        const evaluated = formulaEval.cells.get(`${worksheet.name}!${r},${c}`);
        rowValues.push(cellToString(wsRow.getCell(c).value, evaluated));
      }
      rows.push(rowValues);
    }
    return rows;
  }
  throw new UserImportError("UNSUPPORTED_FILE_TYPE", "仅支持 .csv 或 .xlsx 文件", 400);
}

function splitPrimaryTokens(raw: string): string[] {
  return raw
    .split(/[;；]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildActiveDepartmentOptions(departments: DepartmentRow[]): ActiveDepartmentOption[] {
  const active = departments.filter((dept) => dept.status === "active");
  const byId = new Map(active.map((dept) => [dept.id, dept]));
  const childrenByParent = new Map<string | null, DepartmentRow[]>();
  for (const dept of active) {
    const parentKey = dept.parentId && byId.has(dept.parentId) ? dept.parentId : null;
    const list = childrenByParent.get(parentKey) ?? [];
    list.push(dept);
    childrenByParent.set(parentKey, list);
  }

  const options: ActiveDepartmentOption[] = [];
  const visited = new Set<string>();
  const walk = (dept: DepartmentRow, parentPath: string) => {
    if (visited.has(dept.id)) return;
    visited.add(dept.id);
    const name = dept.name.trim();
    const code = dept.code.trim();
    const path = parentPath ? `${parentPath} / ${name}` : name;
    options.push({
      dept,
      path,
      optionLabel: `${code} - ${path}`,
    });
    for (const child of childrenByParent.get(dept.id) ?? []) {
      walk(child, path);
    }
  };

  for (const root of childrenByParent.get(null) ?? []) {
    walk(root, "");
  }
  for (const dept of active) {
    if (!visited.has(dept.id)) {
      walk(dept, "");
    }
  }
  return options;
}

function sortRolesForTemplate(roles: RoleSummary[]): RoleSummary[] {
  const member = roles.find((role) => role.id === "role_member");
  const rest = roles.filter((role) => role.id !== "role_member");
  return member ? [member, ...rest] : rest;
}

function parseSystemRole(raw: string): UserRole | null {
  const normalized = raw.trim().toLowerCase();
  if (
    !normalized ||
    normalized === "user" ||
    normalized === "成员" ||
    normalized === "普通用户" ||
    normalized === "false" ||
    normalized === "no" ||
    normalized === "0"
  ) {
    return "user";
  }
  if (
    normalized === "admin" ||
    normalized === "管理员" ||
    normalized === "系统管理员" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "1"
  ) {
    return "admin";
  }
  return null;
}

function resolveRoleTokens(
  raw: string,
  roles: RoleSummary[],
): { roleIds: string[]; roleNames: string[] } | { error: string } {
  const primaryTokens = splitPrimaryTokens(raw);
  if (primaryTokens.length === 0) {
    const member = roles.find((r) => r.id === "role_member");
    return {
      roleIds: ["role_member"],
      roleNames: [member?.name ?? "成员"],
    };
  }
  const byId = new Map(roles.map((r) => [r.id, r]));
  const byNameLower = new Map(roles.map((r) => [r.name.trim().toLowerCase(), r]));
  const matchSingle = (token: string): RoleSummary | undefined =>
    byId.get(token) ?? byNameLower.get(token.toLowerCase());

  const roleIds: string[] = [];
  const roleNames: string[] = [];
  const seen = new Set<string>();
  const addRole = (matched: RoleSummary) => {
    if (!seen.has(matched.id)) {
      seen.add(matched.id);
      roleIds.push(matched.id);
      roleNames.push(matched.name);
    }
  };

  for (const primaryToken of primaryTokens) {
    const direct = matchSingle(primaryToken);
    if (direct) {
      addRole(direct);
      continue;
    }
    if (/[|、]/.test(primaryToken)) {
      const subTokens = primaryToken
        .split(/[|、]/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (subTokens.length === 0) {
        return { error: `未知角色：${primaryToken}` };
      }
      for (const subToken of subTokens) {
        const matched = matchSingle(subToken);
        if (!matched) {
          return { error: `未知角色：${subToken}` };
        }
        addRole(matched);
      }
      continue;
    }
    return { error: `未知角色：${primaryToken}` };
  }
  return { roleIds, roleNames };
}

function resolveDepartmentTokens(
  raw: string,
  departments: DepartmentRow[],
): { departmentIds: string[]; departmentNames: string[] } | { error: string } {
  const primaryTokens = splitPrimaryTokens(raw);
  if (primaryTokens.length === 0) {
    return { departmentIds: [], departmentNames: [] };
  }
  const activeOptions = buildActiveDepartmentOptions(departments);
  const byCodeLower = new Map<string, DepartmentRow>();
  const byName = new Map<string, DepartmentRow[]>();
  const byOptionLabelLower = new Map<string, DepartmentRow>();
  for (const option of activeOptions) {
    const { dept, optionLabel } = option;
    byCodeLower.set(dept.code.trim().toLowerCase(), dept);
    const nameKey = dept.name.trim();
    const list = byName.get(nameKey) ?? [];
    list.push(dept);
    byName.set(nameKey, list);
    byOptionLabelLower.set(optionLabel.toLowerCase(), dept);
    const shortLabelKey = `${dept.code.trim()} - ${nameKey}`.toLowerCase();
    if (!byOptionLabelLower.has(shortLabelKey)) {
      byOptionLabelLower.set(shortLabelKey, dept);
    }
  }

  const matchSingle = (token: string): { dept: DepartmentRow } | { error: string } => {
    const byCode = byCodeLower.get(token.toLowerCase());
    if (byCode) return { dept: byCode };

    const nameMatches = byName.get(token);
    if (nameMatches) {
      if (nameMatches.length > 1) {
        return { error: `存在多个同名部门「${token}」，请改用部门编码` };
      }
      if (nameMatches[0]) {
        return { dept: nameMatches[0] };
      }
    }

    const byOption = byOptionLabelLower.get(token.toLowerCase());
    if (byOption) return { dept: byOption };

    const sepIdx = token.indexOf(" - ");
    if (sepIdx > 0) {
      const codePrefix = token.slice(0, sepIdx).trim().toLowerCase();
      const byPrefix = byCodeLower.get(codePrefix);
      if (byPrefix) return { dept: byPrefix };
    }

    return { error: `未知部门：${token}` };
  };

  const departmentIds: string[] = [];
  const departmentNames: string[] = [];
  const seen = new Set<string>();
  const addDepartment = (matched: DepartmentRow) => {
    if (!seen.has(matched.id)) {
      seen.add(matched.id);
      departmentIds.push(matched.id);
      departmentNames.push(matched.name);
    }
  };

  for (const primaryToken of primaryTokens) {
    const direct = matchSingle(primaryToken);
    if ("dept" in direct) {
      addDepartment(direct.dept);
      continue;
    }
    if (!direct.error.startsWith("存在多个同名部门") && /[|、]/.test(primaryToken)) {
      const subTokens = primaryToken
        .split(/[|、]/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (subTokens.length === 0) {
        return direct;
      }
      for (const subToken of subTokens) {
        const subMatch = matchSingle(subToken);
        if ("error" in subMatch) {
          return subMatch;
        }
        addDepartment(subMatch.dept);
      }
      continue;
    }
    return direct;
  }
  return { departmentIds, departmentNames };
}

function styleTemplateHeaderRow(sheet: ExcelJS.Worksheet): void {
  const headerRow = sheet.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = TEMPLATE_HEADER_FONT;
    cell.fill = TEMPLATE_HEADER_FILL;
    cell.border = TEMPLATE_HEADER_BORDER;
    cell.alignment = { vertical: "middle" };
  });
}

/** Generate a dynamic .xlsx import template with dropdown lists populated from live DB roles and departments. */
export async function buildUserImportTemplate(
  db: Db,
  options: { allowDepartments: boolean },
): Promise<Buffer> {
  const allRoles = sortRolesForTemplate(listRoles(db));
  const activeDeptOptions = options.allowDepartments
    ? buildActiveDepartmentOptions(listDepartments(db))
    : [];

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DataChat";
  workbook.created = new Date();

  const importSheet = workbook.addWorksheet("用户导入", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const importColumns: Partial<ExcelJS.Column>[] = [
    { header: "用户名", key: "username", width: 20, style: { numFmt: "@" } },
    { header: "显示名称", key: "displayName", width: 20, style: { numFmt: "@" } },
    { header: "初始密码", key: "password", width: 20, style: { numFmt: "@" } },
    { header: "系统角色", key: "role", width: 16, style: { numFmt: "@" } },
    { header: "功能角色", key: "roles", width: 26, style: { numFmt: "@" } },
  ];
  if (options.allowDepartments) {
    importColumns.push({
      header: "部门编码",
      key: "departments",
      width: 34,
      style: { numFmt: "@" },
    });
  }
  importSheet.columns = importColumns;
  styleTemplateHeaderRow(importSheet);

  const firstRoleExample = allRoles[0]?.name ?? "成员";
  const twoRolesExample =
    allRoles.length > 1 ? `${allRoles[0]!.name};${allRoles[1]!.name}` : firstRoleExample;
  const firstDeptExample = activeDeptOptions[0]?.optionLabel ?? "";
  const secondDeptExample =
    activeDeptOptions[1]?.optionLabel ?? activeDeptOptions[0]?.optionLabel ?? "";

  importSheet.addRow({
    username: "zhangsan",
    displayName: "张三",
    password: "",
    role: "普通用户",
    roles: firstRoleExample,
    ...(options.allowDepartments ? { departments: firstDeptExample } : {}),
  });
  importSheet.addRow({
    username: "lisi",
    displayName: "李四",
    password: "InitPass123",
    role: "普通用户",
    roles: twoRolesExample,
    ...(options.allowDepartments ? { departments: secondDeptExample } : {}),
  });

  const maxTemplateRow = USER_IMPORT_MAX_ROWS + 1;
  const dataValidations = (importSheet as unknown as WorksheetWithDataValidations).dataValidations;
  if (dataValidations) {
    dataValidations.add(`D2:D${maxTemplateRow}`, {
      type: "list",
      allowBlank: true,
      formulae: ["'选项参考'!$A$2:$A$3"],
      showInputMessage: true,
      promptTitle: "系统角色",
      prompt: "请从下拉列表选择：普通用户（默认）或系统管理员",
      showErrorMessage: true,
      errorStyle: "warning",
      errorTitle: "系统角色提示",
      error: "建议从下拉列表选择「普通用户」或「系统管理员」",
    });
    if (allRoles.length > 0) {
      dataValidations.add(`E2:E${maxTemplateRow}`, {
        type: "list",
        allowBlank: true,
        formulae: [`'选项参考'!$C$2:$C$${allRoles.length + 1}`],
        showInputMessage: true,
        promptTitle: "功能角色",
        prompt: "可下拉单选；如需多个角色请用分号 ; 分隔，留空默认「成员」",
        showErrorMessage: false,
      });
    }
    if (options.allowDepartments && activeDeptOptions.length > 0) {
      dataValidations.add(`F2:F${maxTemplateRow}`, {
        type: "list",
        allowBlank: true,
        formulae: [`'选项参考'!$E$2:$E$${activeDeptOptions.length + 1}`],
        showInputMessage: true,
        promptTitle: "部门编码",
        prompt: "可下拉单选；如需多个部门请用分号 ; 分隔，留空表示暂不分配",
        showErrorMessage: false,
      });
    }
  }

  const refSheet = workbook.addWorksheet("选项参考", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const refColumns: Partial<ExcelJS.Column>[] = [
    { header: "系统角色", key: "sysRole", width: 16 },
    { header: "系统角色说明", key: "sysDesc", width: 38 },
    { header: "功能角色", key: "roleName", width: 22 },
    { header: "功能角色说明", key: "roleDesc", width: 32 },
  ];
  if (options.allowDepartments) {
    refColumns.push(
      { header: "部门选项（下拉值）", key: "deptOption", width: 34 },
      { header: "部门编码", key: "deptCode", width: 18 },
      { header: "部门路径", key: "deptPath", width: 32 },
    );
  }
  refSheet.columns = refColumns;

  const maxRefRows = Math.max(
    SYSTEM_ROLE_OPTIONS.length,
    allRoles.length,
    options.allowDepartments ? Math.max(activeDeptOptions.length, 1) : 0,
  );
  for (let i = 0; i < maxRefRows; i += 1) {
    const sysOpt = SYSTEM_ROLE_OPTIONS[i];
    const roleOpt = allRoles[i];
    const deptOpt = options.allowDepartments ? activeDeptOptions[i] : undefined;
    const rowData: Record<string, string> = {
      sysRole: sysOpt?.value ?? "",
      sysDesc: sysOpt?.description ?? "",
      roleName: roleOpt?.name ?? "",
      roleDesc:
        roleOpt?.description?.trim() ||
        (roleOpt ? (roleOpt.builtin ? "内置角色" : "自定义角色") : ""),
    };
    if (options.allowDepartments) {
      rowData.deptOption =
        deptOpt?.optionLabel ??
        (i === 0 && activeDeptOptions.length === 0
          ? "（当前暂无启用部门，请先在部门管理中创建）"
          : "");
      rowData.deptCode = deptOpt?.dept.code ?? "";
      rowData.deptPath = deptOpt?.path ?? "";
    }
    refSheet.addRow(rowData);
  }
  styleTemplateHeaderRow(refSheet);

  const guideSheet = workbook.addWorksheet("填写说明", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  guideSheet.columns = [
    { header: "字段", key: "field", width: 16 },
    { header: "是否必填", key: "required", width: 12 },
    { header: "填写规则", key: "rule", width: 56 },
    { header: "示例", key: "example", width: 32 },
  ];
  const guideFirstDeptExample = firstDeptExample || "SALES - 销售部";

  guideSheet.addRow({
    field: "用户名",
    required: "必填",
    rule: "2 到 64 个字符（不区分大小写，系统内唯一，已存在账号将跳过）",
    example: "zhangsan",
  });
  guideSheet.addRow({
    field: "显示名称",
    required: "选填",
    rule: "用于界面展示的姓名或昵称，最多 64 个字符，留空则显示用户名",
    example: "张三",
  });
  guideSheet.addRow({
    field: "初始密码",
    required: "选填",
    rule: "8 到 200 个字符；留空则使用弹窗填写的统一默认密码或自动生成 12 位随机密码",
    example: "InitPass123",
  });
  guideSheet.addRow({
    field: "系统角色",
    required: "选填",
    rule: "请从下拉列表选择「普通用户」或「系统管理员」（也兼容 user / admin）；留空默认「普通用户」",
    example: "普通用户",
  });
  guideSheet.addRow({
    field: "功能角色",
    required: "选填",
    rule: "可从下拉列表单选；如需分配多个功能角色，请用英文或中文分号（;）分隔；留空默认「成员」",
    example: twoRolesExample,
  });
  if (options.allowDepartments) {
    guideSheet.addRow({
      field: "部门编码",
      required: "选填",
      rule: "可从下拉列表选择「编码 - 部门路径」（也兼容直接填部门编码或唯一部门名称）；多个部门用分号（;）分隔",
      example: guideFirstDeptExample,
    });
  }
  guideSheet.addRow({
    field: "导入限制",
    required: "说明",
    rule: `单次最多导入 ${USER_IMPORT_MAX_ROWS} 名用户、文件不超过 2 MB；「用户导入」第 2-3 行为示例数据，导入前请修改或删除，并保持其为第一个工作表且勿修改表头名称。`,
    example: "",
  });
  guideSheet.getColumn("rule").alignment = { wrapText: true, vertical: "top" };
  styleTemplateHeaderRow(guideSheet);

  const output = await workbook.xlsx.writeBuffer();
  return Buffer.from(output);
}

export async function importUsersBatch(
  db: Db,
  input: {
    table: string[][];
    defaultPassword?: string;
    allowDepartments: boolean;
  },
): Promise<UserImportResult> {
  const defaultPassword = input.defaultPassword?.trim() ? input.defaultPassword : undefined;
  if (defaultPassword !== undefined && (defaultPassword.length < 8 || defaultPassword.length > 200)) {
    throw new UserImportError(
      "INVALID_DEFAULT_PASSWORD",
      "默认初始密码长度需在 8 到 200 个字符之间",
      400,
    );
  }

  const nonEmptyRows = input.table.filter((row) => row.some((cell) => cell.trim() !== ""));
  if (nonEmptyRows.length === 0) {
    throw new UserImportError("EMPTY_FILE", "导入文件为空", 400);
  }

  const headerRow = nonEmptyRows[0] ?? [];
  const columnIndexes = new Map<ColumnKey, number>();
  headerRow.forEach((cell, idx) => {
    const key = HEADER_ALIASES[cell.trim().toLowerCase()];
    if (key && !columnIndexes.has(key)) {
      columnIndexes.set(key, idx);
    }
  });
  if (!columnIndexes.has("username")) {
    throw new UserImportError(
      "MISSING_HEADER",
      "缺少必需的用户名列（请包含 username 或 用户名 表头）",
      400,
    );
  }

  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length === 0) {
    throw new UserImportError("EMPTY_FILE", "导入文件没有用户数据行", 400);
  }
  if (dataRows.length > USER_IMPORT_MAX_ROWS) {
    throw new UserImportError(
      "TOO_MANY_ROWS",
      `单次最多导入 ${USER_IMPORT_MAX_ROWS} 名用户，当前共有 ${dataRows.length} 行`,
      400,
    );
  }

  const allRoles = listRoles(db);
  const activeDepartments = listDepartments(db).filter((dept) => dept.status === "active");
  const seenUsernames = new Set<string>();

  const created: ImportedUserRecord[] = [];
  const skipped: SkippedUserRecord[] = [];
  const errors: FailedUserRecord[] = [];

  for (let i = 0; i < dataRows.length; i += 1) {
    const rowNumber = i + 2;
    const cells = dataRows[i] ?? [];
    const getCell = (key: ColumnKey): string => {
      const idx = columnIndexes.get(key);
      return idx === undefined ? "" : (cells[idx] ?? "").trim();
    };

    const rawUsername = getCell("username");
    const username = normalizeUsername(rawUsername);
    if (username.length < 2 || username.length > 64) {
      errors.push({
        row: rowNumber,
        ...(rawUsername ? { username: rawUsername } : {}),
        reason: "用户名长度需在 2 到 64 个字符之间",
      });
      continue;
    }

    if (seenUsernames.has(username)) {
      skipped.push({ row: rowNumber, username, reason: "文件内重复用户名" });
      continue;
    }
    seenUsernames.add(username);

    if (findUserByUsername(db, username)) {
      skipped.push({ row: rowNumber, username, reason: "用户名已存在" });
      continue;
    }

    const rawDisplayName = getCell("displayName");
    if (rawDisplayName.length > 64) {
      errors.push({ row: rowNumber, username, reason: "显示名称不能超过 64 个字符" });
      continue;
    }
    const displayName = rawDisplayName || null;

    const systemRole = parseSystemRole(getCell("role"));
    if (!systemRole) {
      errors.push({
        row: rowNumber,
        username,
        reason: `系统角色不合法：${getCell("role")}（仅支持 普通用户 / 系统管理员 / user / admin）`,
      });
      continue;
    }

    const roleResolved = resolveRoleTokens(getCell("roles"), allRoles);
    if ("error" in roleResolved) {
      errors.push({ row: rowNumber, username, reason: roleResolved.error });
      continue;
    }

    const rawDepartments = getCell("departments");
    if (splitPrimaryTokens(rawDepartments).length > 0 && !input.allowDepartments) {
      errors.push({ row: rowNumber, username, reason: "缺少部门管理权限" });
      continue;
    }
    const deptResolved = resolveDepartmentTokens(rawDepartments, activeDepartments);
    if ("error" in deptResolved) {
      errors.push({ row: rowNumber, username, reason: deptResolved.error });
      continue;
    }

    const rowPassword = getCell("password");
    if (rowPassword && (rowPassword.length < 8 || rowPassword.length > 200)) {
      errors.push({
        row: rowNumber,
        username,
        reason: "初始密码长度需在 8 到 200 个字符之间",
      });
      continue;
    }
    const initialPassword = rowPassword || defaultPassword || generateTemporaryPassword(12);
    const passwordGenerated = !rowPassword && !defaultPassword;

    const passwordHash = await hashPassword(initialPassword);
    const userId = randomUUID();
    const now = Date.now();
    try {
      db.transaction((tx) => {
        insertUser(tx, {
          id: userId,
          username,
          passwordHash,
          role: systemRole,
          displayName,
          createdAt: now,
        });
        setUserRoles(tx, userId, roleResolved.roleIds);
        if (deptResolved.departmentIds.length > 0) {
          setUserDepartments(
            tx,
            userId,
            deptResolved.departmentIds,
            deptResolved.departmentIds[0] ?? null,
          );
        }
      });
    } catch (error) {
      if (error instanceof DuplicateUsernameError) {
        skipped.push({ row: rowNumber, username, reason: "用户名已存在" });
        continue;
      }
      throw error;
    }

    created.push({
      row: rowNumber,
      id: userId,
      username,
      displayName,
      role: systemRole,
      roles: roleResolved.roleNames,
      departments: deptResolved.departmentNames,
      initialPassword,
      passwordGenerated,
    });
  }

  return {
    summary: {
      total: dataRows.length,
      created: created.length,
      skipped: skipped.length,
      failed: errors.length,
    },
    created,
    skipped,
    errors,
  };
}
