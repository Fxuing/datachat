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
import { decodeCsvBuffer, parseCsvText } from "./file-import.js";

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

function cellToString(value: unknown): string {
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
      return cellToString(obj.result);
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
    const workbook = new ExcelJS.Workbook();
    try {
      const arrayBuffer = Uint8Array.from(buffer).buffer;
      await workbook.xlsx.load(arrayBuffer);
    } catch (error) {
      throw new UserImportError(
        "PARSE_ERROR",
        `无法解析 .xlsx 文件：${error instanceof Error ? error.message : String(error)}`,
        400,
      );
    }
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
        rowValues.push(cellToString(wsRow.getCell(c).value));
      }
      rows.push(rowValues);
    }
    return rows;
  }
  throw new UserImportError("UNSUPPORTED_FILE_TYPE", "仅支持 .csv 或 .xlsx 文件", 400);
}

function splitListTokens(raw: string): string[] {
  return raw
    .split(/[;；|、]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseSystemRole(raw: string): UserRole | null {
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized === "user" || normalized === "成员" || normalized === "普通用户" || normalized === "false" || normalized === "no" || normalized === "0") {
    return "user";
  }
  if (normalized === "admin" || normalized === "管理员" || normalized === "true" || normalized === "yes" || normalized === "1") {
    return "admin";
  }
  return null;
}

function resolveRoleTokens(tokens: string[], roles: RoleSummary[]): { roleIds: string[]; roleNames: string[] } | { error: string } {
  if (tokens.length === 0) {
    const member = roles.find((r) => r.id === "role_member");
    return {
      roleIds: ["role_member"],
      roleNames: [member?.name ?? "成员"],
    };
  }
  const byId = new Map(roles.map((r) => [r.id, r]));
  const byNameLower = new Map(roles.map((r) => [r.name.trim().toLowerCase(), r]));
  const roleIds: string[] = [];
  const roleNames: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const matched = byId.get(token) ?? byNameLower.get(token.toLowerCase());
    if (!matched) {
      return { error: `未知角色：${token}` };
    }
    if (!seen.has(matched.id)) {
      seen.add(matched.id);
      roleIds.push(matched.id);
      roleNames.push(matched.name);
    }
  }
  return { roleIds, roleNames };
}

function resolveDepartmentTokens(
  tokens: string[],
  departments: DepartmentRow[],
): { departmentIds: string[]; departmentNames: string[] } | { error: string } {
  if (tokens.length === 0) {
    return { departmentIds: [], departmentNames: [] };
  }
  const byCodeLower = new Map<string, DepartmentRow>();
  const byName = new Map<string, DepartmentRow[]>();
  for (const dept of departments) {
    byCodeLower.set(dept.code.trim().toLowerCase(), dept);
    const list = byName.get(dept.name.trim()) ?? [];
    list.push(dept);
    byName.set(dept.name.trim(), list);
  }

  const departmentIds: string[] = [];
  const departmentNames: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const byCode = byCodeLower.get(token.toLowerCase());
    let matched = byCode;
    if (!matched) {
      const nameMatches = byName.get(token);
      if (nameMatches && nameMatches.length > 1) {
        return { error: `存在多个同名部门「${token}」，请改用部门编码` };
      }
      matched = nameMatches?.[0];
    }
    if (!matched) {
      return { error: `未知部门：${token}` };
    }
    if (!seen.has(matched.id)) {
      seen.add(matched.id);
      departmentIds.push(matched.id);
      departmentNames.push(matched.name);
    }
  }
  return { departmentIds, departmentNames };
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
        reason: `系统角色不合法：${getCell("role")}（仅支持 user / admin）`,
      });
      continue;
    }

    const roleResolved = resolveRoleTokens(splitListTokens(getCell("roles")), allRoles);
    if ("error" in roleResolved) {
      errors.push({ row: rowNumber, username, reason: roleResolved.error });
      continue;
    }

    const deptTokens = splitListTokens(getCell("departments"));
    if (deptTokens.length > 0 && !input.allowDepartments) {
      errors.push({ row: rowNumber, username, reason: "缺少部门管理权限" });
      continue;
    }
    const deptResolved = resolveDepartmentTokens(deptTokens, activeDepartments);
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
