import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { changePasswordSchema, loginSchema } from "@datachat/shared";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { findUserById, findUserByUsername, toPublicUser } from "../db/repositories/users.js";
import { listRolesForUser } from "../db/repositories/roles.js";
import { listUserDepartments, listUserDepartmentRows } from "../db/repositories/departments.js";
import { resolveUserAccess } from "../auth/access.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { extractBearerToken, SESSION_COOKIE } from "../auth/guard.js";
import type { SessionSigner } from "../auth/jwt.js";
import { safeRecordAuditEvent } from "../services/audit.js";

export interface AuthRouteOptions {
  config: AppConfig;
  db: Db;
  signer: SessionSigner;
}

/**
 * Valid Argon2id hash used when the username does not exist. Verifying against
 * it keeps the unknown-user path roughly as expensive as a real password check.
 */
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$NysYmsmDtseTJhNPHSzxyg$2dP3ZASJhU4UT7T2Qf3Hc4OxO+3iD9MbbBwMVco2e3k";

const SESSION_TTL_SECONDS = 12 * 60 * 60;

/** True when the client explicitly asks for Bearer token delivery via X-Auth-Mode. */
export function isBearerAuthMode(request: FastifyRequest): boolean {
  const raw = request.headers["x-auth-mode"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim().toLowerCase() === "bearer";
}

function setSessionCookie(
  reply: FastifyReply,
  config: AppConfig,
  request: FastifyRequest,
  token: string,
): void {
  const secure =
    config.cookieSecure ??
    (config.appOrigins.length > 0
      ? config.appOrigins.every((origin) => origin.startsWith("https://"))
      : request.protocol === "https");
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function authRoutes(app: FastifyInstance, opts: AuthRouteOptions): Promise<void> {
  const { config, db, signer } = opts;

  app.post(
    "/api/auth/login",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: { code: "VALIDATION", message: "用户名或密码格式不正确" } });
      }
      const user = findUserByUsername(db, parsed.data.username);
      const ok = await verifyPassword(
        user?.passwordHash ?? DUMMY_PASSWORD_HASH,
        parsed.data.password,
      );
      if (!user || user.status !== "active" || !ok) {
        safeRecordAuditEvent(db, {
          actorUserId: user?.id ?? null,
          action: "login_failed",
          status: "rejected",
          targetUserId: user?.id ?? null,
          ip: request.ip,
          detail: { username: parsed.data.username },
        });
        return reply.code(401).send({ error: { code: "AUTH_FAILED", message: "用户名或密码错误" } });
      }
      const token = await signer.sign({
        sub: user.id,
        username: user.username,
        role: user.role,
        tv: user.tokenVersion,
      });
      db.update(users).set({ lastLoginAt: Date.now() }).where(eq(users.id, user.id)).run();
      safeRecordAuditEvent(db, {
        actorUserId: user.id,
        action: "login",
        status: "ok",
        targetUserId: user.id,
        ip: request.ip,
      });
      if (isBearerAuthMode(request)) {
        reply.header("Cache-Control", "no-store");
        return {
          user: toPublicUser(user),
          accessToken: token,
          expiresIn: SESSION_TTL_SECONDS,
        };
      }
      setSessionCookie(reply, config, request, token);
      return { user: toPublicUser(user) };
    },
  );

  app.post("/api/auth/logout", async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.post(
    "/api/auth/password",
    {
      preHandler: app.authenticate,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const parsed = changePasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: { code: "VALIDATION", message: "密码格式不正确，新密码至少 8 个字符" } });
      }
      if (parsed.data.currentPassword === parsed.data.newPassword) {
        return reply
          .code(400)
          .send({ error: { code: "VALIDATION", message: "新密码不能与当前密码相同" } });
      }

      const user = findUserById(db, request.authUser!.id);
      if (!user || user.status !== "active") {
        return reply
          .code(401)
          .send({ error: { code: "AUTH_REQUIRED", message: "登录已失效，请重新登录" } });
      }

      const matched = await verifyPassword(user.passwordHash, parsed.data.currentPassword);
      if (!matched) {
        safeRecordAuditEvent(db, {
          actorUserId: user.id,
          action: "user_update",
          status: "rejected",
          targetUserId: user.id,
          ip: request.ip,
          detail: {
            operation: "change_password",
            username: user.username,
            reason: "invalid_current_password",
          },
        });
        return reply
          .code(400)
          .send({ error: { code: "INVALID_PASSWORD", message: "当前密码不正确" } });
      }

      const nextPasswordHash = await hashPassword(parsed.data.newPassword);
      const nextTokenVersion = user.tokenVersion + 1;
      db.update(users)
        .set({ passwordHash: nextPasswordHash, tokenVersion: nextTokenVersion })
        .where(eq(users.id, user.id))
        .run();

      const token = await signer.sign({
        sub: user.id,
        username: user.username,
        role: user.role,
        tv: nextTokenVersion,
      });
      const useBearer = Boolean(extractBearerToken(request)) || isBearerAuthMode(request);
      if (!useBearer) {
        setSessionCookie(reply, config, request, token);
      }

      safeRecordAuditEvent(db, {
        actorUserId: user.id,
        action: "user_update",
        targetUserId: user.id,
        ip: request.ip,
        detail: {
          operation: "change_password",
          username: user.username,
          passwordChanged: true,
        },
      });
      if (useBearer) {
        reply.header("Cache-Control", "no-store");
        return { ok: true, accessToken: token, expiresIn: SESSION_TTL_SECONDS };
      }
      return { ok: true };
    },
  );

  app.get("/api/auth/me", { preHandler: app.authenticate }, async (request) => {
    const user = request.authUser!;
    return {
      user: toPublicUser(user),
      permissions: [...resolveUserAccess(db, user).permissions],
      roles: listRolesForUser(db, user.id).map((role) => ({ id: role.id, name: role.name })),
      departments: listUserDepartments(db, user.id).map((id) => ({ id })),
      departmentNames: listUserDepartmentRows(db, user.id).map((row) => row.name),
    };
  });
}
