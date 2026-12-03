import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import {
  countActiveAdmins,
  DuplicateUsernameError,
  findUserById,
  findUserByUsername,
  insertUser,
  toPublicUser,
  type UserRow,
} from "../db/repositories/users.js";
import { hashPassword, generateTemporaryPassword } from "../auth/password.js";
import { listGrantedUserIds, replaceGrants } from "../db/repositories/grants.js";
import { findDatasource } from "../db/repositories/datasources.js";
import {
  findRole,
  listRoleIdsForUser,
  listRolesForUser,
  setUserRoles,
  UnknownRoleError,
} from "../db/repositories/roles.js";
import { safeRecordAuditEvent } from "../services/audit.js";
import {
  buildUserImportTemplate,
  importUsersBatch,
  parseUserImportBuffer,
  parseUserImportCsvText,
  USER_IMPORT_MAX_FILE_BYTES,
  UserImportError,
} from "../services/user-import.js";
import {
  DepartmentError,
  listDepartmentIdsForDatasource,
  listInheritedDatasourceUsers,
  listUserDepartmentRows,
  replaceDatasourceDepartmentGrants,
} from "../db/repositories/departments.js";

class LastAdminError extends Error {}

const roleIdsSchema = z.array(z.string().min(1)).max(20).optional();

const createUserSchema = z.object({
  username: z.string().trim().min(2).max(64),
  password: z.string().min(8).max(200),
  displayName: z.string().trim().max(64).optional(),
  role: z.enum(["admin", "user"]).default("user"),
  roleIds: roleIdsSchema,
});

const updateUserSchema = z.object({
  role: z.enum(["admin", "user"]).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  displayName: z.string().trim().max(64).nullable().optional(),
  password: z.string().min(8).max(200).optional(),
  roleIds: roleIdsSchema,
});

const resetPasswordSchema = z.object({
  password: z.string().min(8).max(200).optional(),
});

const jsonImportUsersSchema = z.object({
  csv: z.string().min(1),
  defaultPassword: z.string().optional(),
});

const idParamsSchema = z.object({ id: z.string().uuid() });

/** Empty assignments and unknown roles are rejected before any write happens. */
function roleAssignmentError(
  db: Db,
  roleIds: string[],
): { code: string; message: string } | null {
  if (roleIds.length === 0) {
    return { code: "ROLE_REQUIRED", message: "至少需要选择一个角色" };
  }
  const missing = roleIds.find((roleId) => !findRole(db, roleId));
  return missing ? { code: "UNKNOWN_ROLE", message: `未知角色：${missing}` } : null;
}

function toAdminUser(db: Db, row: UserRow) {
  return {
    ...toPublicUser(row),
    createdAt: row.createdAt,
    roleIds: listRoleIdsForUser(db, row.id),
    roles: listRolesForUser(db, row.id).map((role) => ({ id: role.id, name: role.name })),
    departments: listUserDepartmentRows(db, row.id),
  };
}

export async function adminUserRoutes(app: FastifyInstance, opts: { db: Db }): Promise<void> {
  const { db } = opts;
  const usersAdmin = app.requirePermission("admin.users");
  const datasourcesAdmin = app.requirePermission("admin.datasources");

  app.get("/api/admin/users", { preHandler: usersAdmin }, async () => {
    const rows = db.select().from(users).all();
    return { users: rows.map((row) => toAdminUser(db, row)) };
  });

  app.post("/api/admin/users", { preHandler: usersAdmin }, async (request, reply) => {
    const parsed = createUserSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: "VALIDATION", message: "参数不合法", details: parsed.error.flatten() },
      });
    }
    const exists = findUserByUsername(db, parsed.data.username);
    if (exists) {
      return reply.code(409).send({ error: { code: "CONFLICT", message: "用户名已存在" } });
    }
    // New users default to the built-in member role; an explicit list must not
    // silently gain member, and an empty list is never persisted.
    const roleIds = parsed.data.roleIds ?? ["role_member"];
    const roleError = roleAssignmentError(db, roleIds);
    if (roleError) {
      return reply.code(400).send({ error: roleError });
    }
    let row: UserRow;
    const passwordHash = await hashPassword(parsed.data.password);
    try {
      row = db.transaction((tx) => {
        const inserted = insertUser(tx, {
          id: randomUUID(),
          username: parsed.data.username,
          passwordHash,
          role: parsed.data.role,
          displayName: parsed.data.displayName ?? null,
          createdAt: Date.now(),
        });
        setUserRoles(tx, inserted.id, roleIds);
        return inserted;
      });
    } catch (error) {
      if (error instanceof DuplicateUsernameError) {
        return reply.code(409).send({ error: { code: "CONFLICT", message: "用户名已存在" } });
      }
      if (error instanceof UnknownRoleError) {
        return reply
          .code(400)
          .send({ error: { code: "UNKNOWN_ROLE", message: `未知角色：${error.roleId}` } });
      }
      throw error;
    }
    safeRecordAuditEvent(db, {
      actorUserId: request.authUser?.id ?? null,
      action: "user_create",
      targetUserId: row.id,
      ip: request.ip,
      detail: {
        username: row.username,
        role: row.role,
        roleIds: listRoleIdsForUser(db, row.id),
      },
    });
    return reply.code(201).send({ user: toAdminUser(db, row) });
  });

  app.patch("/api/admin/users/:id", { preHandler: usersAdmin }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    const body = updateUserSchema.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send({ error: { code: "VALIDATION", message: "参数不合法" } });
    }
    const target = findUserById(db, params.data.id);
    if (!target) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: "用户不存在" } });
    }

    const nextRole = body.data.role ?? target.role;
    const nextStatus = body.data.status ?? target.status;
    const nextRoleIds = body.data.roleIds;
    if (nextRoleIds !== undefined) {
      const roleError = roleAssignmentError(db, nextRoleIds);
      if (roleError) {
        return reply.code(400).send({ error: roleError });
      }
    }

    // An admin may edit their own profile, but not lock themselves out.
    if (target.id === request.user?.sub) {
      if (target.role === "admin" && nextRole !== "admin") {
        return reply
          .code(409)
          .send({ error: { code: "CONFLICT", message: "不能修改自己的管理员角色" } });
      }
      if (nextStatus === "disabled") {
        return reply.code(409).send({ error: { code: "CONFLICT", message: "不能禁用自己的账号" } });
      }
    }

    // Never let the system end up without an active admin. Hashing happens
    // before the check, and the count + update run in one transaction so two
    // concurrent requests cannot both observe two admins and demote both.
    const removesActiveAdmin =
      target.role === "admin" &&
      target.status === "active" &&
      (nextRole !== "admin" || nextStatus !== "active");
    const nextPasswordHash = body.data.password
      ? await hashPassword(body.data.password)
      : target.passwordHash;
    if (removesActiveAdmin && countActiveAdmins(db) <= 1) {
      return reply
        .code(409)
        .send({ error: { code: "CONFLICT", message: "系统至少需要保留一名可用管理员" } });
    }

    try {
      db.transaction((tx) => {
        if (removesActiveAdmin && countActiveAdmins(tx) <= 1) {
          throw new LastAdminError();
        }
        tx.update(users)
          .set({
            role: nextRole,
            status: nextStatus,
            displayName:
              body.data.displayName === undefined ? target.displayName : body.data.displayName,
            passwordHash: nextPasswordHash,
            ...(body.data.password ? { tokenVersion: target.tokenVersion + 1 } : {}),
          })
          .where(eq(users.id, target.id))
          .run();
        if (nextRoleIds !== undefined) {
          setUserRoles(tx, target.id, nextRoleIds);
        }
      });
    } catch (error) {
      if (error instanceof LastAdminError) {
        return reply
          .code(409)
          .send({ error: { code: "CONFLICT", message: "系统至少需要保留一名可用管理员" } });
      }
      if (error instanceof UnknownRoleError) {
        return reply
          .code(400)
          .send({ error: { code: "UNKNOWN_ROLE", message: `未知角色：${error.roleId}` } });
      }
      throw error;
    }
    const updated = findUserById(db, target.id)!;
    safeRecordAuditEvent(db, {
      actorUserId: request.authUser?.id ?? null,
      action: "user_update",
      targetUserId: updated.id,
      ip: request.ip,
      detail: {
        username: updated.username,
        role: updated.role,
        status: updated.status,
        passwordChanged: Boolean(body.data.password),
        roleIds: listRoleIdsForUser(db, updated.id),
      },
    });
    return { user: toAdminUser(db, updated) };
  });

  app.post(
    "/api/admin/users/:id/reset-password",
    { preHandler: usersAdmin },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      const body = resetPasswordSchema.safeParse(request.body ?? {});
      if (!params.success || !body.success) {
        return reply
          .code(400)
          .send({ error: { code: "VALIDATION", message: "参数不合法，密码至少 8 个字符" } });
      }
      const target = findUserById(db, params.data.id);
      if (!target) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "用户不存在" } });
      }
      if (target.id === request.user?.sub) {
        return reply.code(409).send({
          error: {
            code: "CONFLICT",
            message: "请通过左下角「修改密码」修改自己的密码",
          },
        });
      }

      const generated = body.data.password === undefined;
      const temporaryPassword = body.data.password ?? generateTemporaryPassword(12);
      const nextPasswordHash = await hashPassword(temporaryPassword);

      db.update(users)
        .set({
          passwordHash: nextPasswordHash,
          tokenVersion: target.tokenVersion + 1,
        })
        .where(eq(users.id, target.id))
        .run();

      const updated = findUserById(db, target.id)!;
      safeRecordAuditEvent(db, {
        actorUserId: request.authUser?.id ?? null,
        action: "user_update",
        targetUserId: updated.id,
        ip: request.ip,
        detail: {
          operation: "reset_password",
          username: updated.username,
          passwordChanged: true,
          generated,
        },
      });
      return {
        user: toAdminUser(db, updated),
        temporaryPassword,
        generated,
      };
    },
  );

  app.get("/api/admin/users/import-template", { preHandler: usersAdmin }, async (request, reply) => {
    const allowDepartments =
      request.authUser?.role === "admin" ||
      Boolean(request.access?.permissions.has("admin.departments"));
    const buffer = await buildUserImportTemplate(db, { allowDepartments });
    return reply
      .header(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      )
      .header(
        "Content-Disposition",
        'attachment; filename="datachat-users-template.xlsx"; filename*=UTF-8\'\'datachat-users-template.xlsx',
      )
      .header("Cache-Control", "no-store")
      .send(buffer);
  });

  app.post("/api/admin/users/import", { preHandler: usersAdmin }, async (request, reply) => {
    try {
      let table: string[][];
      let defaultPassword: string | undefined;

      if (request.isMultipart()) {
        let fileName = "";
        let fileBuffer: Buffer | null = null;
        for await (const part of request.parts()) {
          if (part.type === "file") {
            if (part.fieldname === "file" && !fileBuffer) {
              fileName = part.filename || "users.csv";
              fileBuffer = await part.toBuffer();
              if (part.file.truncated || fileBuffer.length > USER_IMPORT_MAX_FILE_BYTES) {
                throw new UserImportError("FILE_TOO_LARGE", "导入文件不能超过 2 MB", 400);
              }
            } else {
              await part.toBuffer();
            }
          } else if (part.fieldname === "defaultPassword" && typeof part.value === "string") {
            defaultPassword = part.value;
          }
        }
        if (!fileBuffer) {
          throw new UserImportError("MISSING_FILE", "请上传 .csv 或 .xlsx 文件", 400);
        }
        table = await parseUserImportBuffer(fileName, fileBuffer);
      } else {
        const parsed = jsonImportUsersSchema.safeParse(request.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: { code: "VALIDATION", message: "请上传导入文件或提供 CSV 内容" },
          });
        }
        table = parseUserImportCsvText(parsed.data.csv);
        defaultPassword = parsed.data.defaultPassword;
      }

      const allowDepartments =
        request.authUser?.role === "admin" ||
        Boolean(request.access?.permissions.has("admin.departments"));
      const result = await importUsersBatch(db, {
        table,
        defaultPassword,
        allowDepartments,
      });

      safeRecordAuditEvent(db, {
        actorUserId: request.authUser?.id ?? null,
        action: "user_create",
        ip: request.ip,
        detail: {
          operation: "user_import",
          ...result.summary,
        },
      });
      return result;
    } catch (error) {
      if (error instanceof UserImportError) {
        return reply
          .code(error.statusCode)
          .send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });

  app.get(
    "/api/admin/datasources/:id/grants",
    { preHandler: datasourcesAdmin },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: { code: "VALIDATION", message: "参数不合法" } });
      }
      return {
        userIds: listGrantedUserIds(db, params.data.id),
        departmentIds: listDepartmentIdsForDatasource(db, params.data.id),
        inheritedUsers: listInheritedDatasourceUsers(db, params.data.id),
      };
    },
  );

  app.put(
    "/api/admin/datasources/:id/grants",
    { preHandler: datasourcesAdmin },
    async (request, reply) => {
      const params = idParamsSchema.safeParse(request.params);
      const body = z
        .object({
          userIds: z.array(z.string().uuid()).optional(),
          departmentIds: z.array(z.string().uuid()).optional(),
        })
        .refine((data) => data.userIds !== undefined || data.departmentIds !== undefined)
        .safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({ error: { code: "VALIDATION", message: "参数不合法" } });
      }
      if (body.data.departmentIds !== undefined && !findDatasource(db, params.data.id)) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "数据源不存在" } });
      }
      try {
        db.transaction((tx) => {
          const t = tx as unknown as Db;
          if (body.data.userIds !== undefined) {
            replaceGrants(t, params.data.id, body.data.userIds);
          }
          if (body.data.departmentIds !== undefined) {
            replaceDatasourceDepartmentGrants(t, params.data.id, body.data.departmentIds);
          }
        });
      } catch (error) {
        if (error instanceof DepartmentError) {
          return reply.code(400).send({ error: { code: error.code, message: error.message } });
        }
        throw error;
      }
      safeRecordAuditEvent(db, {
        actorUserId: request.authUser?.id ?? null,
        action: "grant_update",
        datasourceId: params.data.id,
        ip: request.ip,
        detail: {
          ...(body.data.userIds !== undefined ? { userIds: body.data.userIds } : {}),
          ...(body.data.departmentIds !== undefined
            ? { departmentIds: body.data.departmentIds }
            : {}),
        },
      });
      return { ok: true };
    },
  );
}
