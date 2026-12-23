import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "../src/app.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertUser } from "../src/db/repositories/users.js";
import { queryAudit, users } from "../src/db/schema.js";
import { hashPassword } from "../src/auth/password.js";
import { testConfig } from "./helpers/config.js";

const config = testConfig;

let db: Db;

beforeEach(async () => {
  const handle = createDb(":memory:");
  db = handle.db;
  migrateDb(db);
  insertUser(db, {
    id: "u1",
    username: "alice",
    passwordHash: await hashPassword("correct-password"),
    role: "user",
    createdAt: Date.now(),
  });
});

describe("auth", () => {
  it("logs in and returns the current user", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct-password" },
    });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies[0];
    expect(cookie?.name).toBe("dc_session");

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      cookies: { dc_session: cookie!.value },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.username).toBe("alice");
    await app.close();
  });

  it("marks the session cookie Secure only for https origins", async () => {
    const httpApp = await buildApp({
      config: { ...config, appOrigins: ["http://65.176.4.70:8080"] },
      db,
      enableRateLimit: false,
    });
    const httpLogin = await httpApp.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct-password" },
    });
    expect(String(httpLogin.headers["set-cookie"])).not.toContain("Secure");
    await httpApp.close();

    const httpsApp = await buildApp({
      config: { ...config, appOrigins: ["https://chat.example.com"] },
      db,
      enableRateLimit: false,
    });
    const httpsLogin = await httpsApp.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct-password" },
    });
    expect(String(httpsLogin.headers["set-cookie"])).toContain("Secure");
    await httpsApp.close();

    const forcedOffApp = await buildApp({
      config: { ...config, appOrigins: ["https://chat.example.com"], cookieSecure: false },
      db,
      enableRateLimit: false,
    });
    const forcedLogin = await forcedOffApp.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct-password" },
    });
    expect(String(forcedLogin.headers["set-cookie"])).not.toContain("Secure");
    await forcedOffApp.close();
  });

  it("rejects wrong password and missing session", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    const bad = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "wrong" },
    });
    expect(bad.statusCode).toBe(401);

    const me = await app.inject({ method: "GET", url: "/api/auth/me" });
    expect(me.statusCode).toBe(401);
    await app.close();
  });

  it("audits successful and failed logins", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct-password" },
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "nobody", password: "wrong" },
    });
    const actions = db.select({ action: queryAudit.action }).from(queryAudit).all();
    expect(actions.map((row) => row.action)).toEqual(
      expect.arrayContaining(["login", "login_failed"]),
    );
    await app.close();
  });

  it("rejects an admin route immediately after the user is demoted", async () => {
    const id = await makeAdmin("root");
    const app = await buildApp({ config, db, enableRateLimit: false });
    const cookie = await login(app, "root", "admin-password");
    expect(
      (await app.inject({ method: "GET", url: "/api/admin/users", cookies: cookie })).statusCode,
    ).toBe(200);

    db.update(users).set({ role: "user" }).where(eq(users.id, id)).run();
    const denied = await app.inject({
      method: "GET",
      url: "/api/admin/users",
      cookies: cookie,
    });
    expect(denied.statusCode).toBe(403);
    await app.close();
  });

  it("rejects a disabled user with 401 on the next request", async () => {
    await makeAdmin("root");
    const app = await buildApp({ config, db, enableRateLimit: false });
    const cookie = await login(app, "root", "admin-password");

    db.update(users).set({ status: "disabled" }).where(eq(users.username, "root")).run();
    const me = await app.inject({ method: "GET", url: "/api/auth/me", cookies: cookie });
    expect(me.statusCode).toBe(401);
    await app.close();
  });

  it("rejects a deleted user with 401 and never returns a null user body", async () => {
    await makeAdmin("root");
    const app = await buildApp({ config, db, enableRateLimit: false });
    const cookie = await login(app, "root", "admin-password");

    db.delete(users).where(eq(users.username, "root")).run();
    const me = await app.inject({ method: "GET", url: "/api/auth/me", cookies: cookie });
    expect(me.statusCode).toBe(401);
    expect(me.json().user).toBeUndefined();
    await app.close();
  });

  it("normalizes default ports and compares the scheme for CSRF", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    const sameOrigin = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { origin: "http://localhost:80", host: "localhost:80" },
    });
    expect(sameOrigin.statusCode).toBe(200);

    const crossScheme = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { origin: "https://localhost", host: "localhost:80" },
    });
    expect(crossScheme.statusCode).toBe(403);

    const refererOnly = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { referer: "http://evil.example/page", host: "localhost:80" },
    });
    expect(refererOnly.statusCode).toBe(403);
    await app.close();
  });

  it("honors APP_ORIGIN as a trusted-origin escape hatch", async () => {
    const app = await buildApp({
      config: { ...config, appOrigins: ["https://chat.example.com"] },
      db,
      enableRateLimit: false,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { origin: "https://chat.example.com", host: "internal:8080" },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  async function makeAdmin(username: string): Promise<string> {
    const hash = await hashPassword("admin-password");
    const row = insertUser(db, {
      id: `admin-${username}`,
      username,
      passwordHash: hash,
      role: "admin",
      createdAt: Date.now(),
    });
    return row.id;
  }

  async function login(
    app: Awaited<ReturnType<typeof buildApp>>,
    username: string,
    password: string,
  ): Promise<{ dc_session: string }> {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username, password },
    });
    expect(response.statusCode).toBe(200);
    return { dc_session: response.cookies[0]!.value };
  }

  it("changes own password, keeps current session valid, and invalidates other sessions", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    const sessionA = await login(app, "alice", "correct-password");
    const sessionB = await login(app, "alice", "correct-password");

    const unauth = await app.inject({
      method: "POST",
      url: "/api/auth/password",
      payload: { currentPassword: "correct-password", newPassword: "new-password-123" },
    });
    expect(unauth.statusCode).toBe(401);

    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/password",
      cookies: sessionA,
      payload: { currentPassword: "wrong-password", newPassword: "new-password-123" },
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe("INVALID_PASSWORD");

    const same = await app.inject({
      method: "POST",
      url: "/api/auth/password",
      cookies: sessionA,
      payload: { currentPassword: "correct-password", newPassword: "correct-password" },
    });
    expect(same.statusCode).toBe(400);

    const changed = await app.inject({
      method: "POST",
      url: "/api/auth/password",
      cookies: sessionA,
      payload: { currentPassword: "correct-password", newPassword: "new-password-123" },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toEqual({ ok: true });
    const refreshedCookie = changed.cookies.find((cookie) => cookie.name === "dc_session")?.value;
    expect(refreshedCookie).toBeTruthy();

    // Current device's refreshed cookie continues working.
    const meCurrent = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      cookies: { dc_session: refreshedCookie! },
    });
    expect(meCurrent.statusCode).toBe(200);

    // Previous sessions on other devices are immediately invalidated.
    const meOldA = await app.inject({ method: "GET", url: "/api/auth/me", cookies: sessionA });
    const meOldB = await app.inject({ method: "GET", url: "/api/auth/me", cookies: sessionB });
    expect(meOldA.statusCode).toBe(401);
    expect(meOldB.statusCode).toBe(401);

    // Old password fails; new password succeeds.
    const oldLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct-password" },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "new-password-123" },
    });
    expect(newLogin.statusCode).toBe(200);

    const auditDump = JSON.stringify(db.select().from(queryAudit).all());
    expect(auditDump).not.toContain("new-password-123");
    expect(auditDump).not.toContain("correct-password");
    await app.close();
  });

  it("supports opt-in Bearer login without cookies and keeps default login cookie-only", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    try {
      const cookieLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "alice", password: "correct-password" },
      });
      expect(cookieLogin.statusCode).toBe(200);
      expect(cookieLogin.json().accessToken).toBeUndefined();
      expect(cookieLogin.cookies.find((c) => c.name === "dc_session")?.value).toBeTruthy();

      const bearerLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "x-auth-mode": "bearer" },
        payload: { username: "alice", password: "correct-password" },
      });
      expect(bearerLogin.statusCode).toBe(200);
      expect(bearerLogin.headers["cache-control"]).toBe("no-store");
      expect(bearerLogin.headers["set-cookie"]).toBeUndefined();
      const body = bearerLogin.json() as {
        user: { username: string };
        accessToken: string;
        expiresIn: number;
      };
      expect(body.user.username).toBe("alice");
      expect(typeof body.accessToken).toBe("string");
      expect(body.accessToken.length).toBeGreaterThan(20);
      expect(body.expiresIn).toBe(12 * 60 * 60);

      const me = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${body.accessToken}` },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user.username).toBe("alice");
    } finally {
      await app.close();
    }
  });

  it("never falls back from invalid Bearer token to cookie and honors disable/token_version", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    try {
      const sessionCookie = await login(app, "alice", "correct-password");
      const bearerLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "x-auth-mode": "bearer" },
        payload: { username: "alice", password: "correct-password" },
      });
      const { accessToken } = bearerLogin.json() as { accessToken: string };

      const badBearerWithValidCookie = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: "Bearer invalid.jwt.token" },
        cookies: sessionCookie,
      });
      expect(badBearerWithValidCookie.statusCode).toBe(401);

      db.update(users).set({ status: "disabled" }).where(eq(users.id, "u1")).run();
      const disabledMe = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(disabledMe.statusCode).toBe(401);

      db.update(users).set({ status: "active", tokenVersion: 2 }).where(eq(users.id, "u1")).run();
      const staleTvMe = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(staleTvMe.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("rotates Bearer token on password change without setting a cookie", async () => {
    const app = await buildApp({ config, db, enableRateLimit: false });
    try {
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { "x-auth-mode": "bearer" },
        payload: { username: "alice", password: "correct-password" },
      });
      const { accessToken: oldToken } = loginRes.json() as { accessToken: string };
      const otherSession = await login(app, "alice", "correct-password");

      const changed = await app.inject({
        method: "POST",
        url: "/api/auth/password",
        headers: { authorization: `Bearer ${oldToken}` },
        payload: { currentPassword: "correct-password", newPassword: "new-password-456" },
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.headers["cache-control"]).toBe("no-store");
      expect(changed.headers["set-cookie"]).toBeUndefined();
      const rotated = changed.json() as {
        ok: boolean;
        accessToken: string;
        expiresIn: number;
      };
      expect(rotated.ok).toBe(true);
      expect(rotated.accessToken).toBeTruthy();
      expect(rotated.accessToken).not.toBe(oldToken);
      expect(rotated.expiresIn).toBe(12 * 60 * 60);

      const meNew = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${rotated.accessToken}` },
      });
      expect(meNew.statusCode).toBe(200);

      const meOldBearer = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${oldToken}` },
      });
      expect(meOldBearer.statusCode).toBe(401);

      const meOldCookie = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        cookies: otherSession,
      });
      expect(meOldCookie.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("enforces CORS_ORIGINS allowlist (including capacitor://) and Bearer CSRF rules", async () => {
    const app = await buildApp({
      config: {
        ...config,
        corsOrigins: ["https://localhost", "capacitor://localhost"],
      },
      db,
      enableRateLimit: false,
    });
    try {
      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/auth/login",
        headers: {
          origin: "capacitor://localhost",
          "access-control-request-method": "POST",
          "access-control-request-headers": "Content-Type, X-Auth-Mode, Authorization",
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe("capacitor://localhost");
      expect(preflight.headers.vary).toBe("Origin");
      expect(preflight.headers["access-control-allow-credentials"]).toBeUndefined();

      const disallowedPreflight = await app.inject({
        method: "OPTIONS",
        url: "/api/auth/login",
        headers: { origin: "https://evil.example" },
      });
      expect(disallowedPreflight.headers["access-control-allow-origin"]).toBeUndefined();

      const allowedLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "capacitor://localhost", "x-auth-mode": "bearer" },
        payload: { username: "alice", password: "correct-password" },
      });
      expect(allowedLogin.statusCode).toBe(200);
      expect(allowedLogin.headers["access-control-allow-origin"]).toBe("capacitor://localhost");
      const { accessToken } = allowedLogin.json() as { accessToken: string };

      const blockedLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "https://evil.example", "x-auth-mode": "bearer" },
        payload: { username: "alice", password: "correct-password" },
      });
      expect(blockedLogin.statusCode).toBe(403);
      expect(blockedLogin.json().error.code).toBe("CSRF");

      const bearerWrite = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: {
          origin: "capacitor://localhost",
          authorization: `Bearer ${accessToken}`,
        },
      });
      expect(bearerWrite.statusCode).toBe(200);

      const sessionCookie = await login(app, "alice", "correct-password");
      const cookieCsrf = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: { origin: "https://evil.example" },
        cookies: sessionCookie,
      });
      expect(cookieCsrf.statusCode).toBe(403);
      expect(cookieCsrf.json().error.code).toBe("CSRF");

      const mixedBearerAndCookieCsrf = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: {
          origin: "https://evil.example",
          authorization: `Bearer ${accessToken}`,
        },
        cookies: sessionCookie,
      });
      expect(mixedBearerAndCookieCsrf.statusCode).toBe(403);
      expect(mixedBearerAndCookieCsrf.json().error.code).toBe("CSRF");
    } finally {
      await app.close();
    }
  });
});
