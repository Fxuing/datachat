import { createHash } from "node:crypto";
import { normalizeUsername } from "@datachat/shared";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import { countActiveAdmins } from "../db/repositories/users.js";
import { users } from "../db/schema.js";
import { hashPassword } from "./password.js";

export interface BootstrapLogger {
  info(fields: Record<string, unknown>, message: string): void;
}

/**
 * Deterministic UUID derived from the bootstrap admin username so ephemeral
 * multi-instance serverless deployments (e.g. Vercel) share a consistent `sub`.
 */
export function bootstrapAdminId(username: string): string {
  const bytes = createHash("sha256")
    .update(`datachat:bootstrap-admin:${normalizeUsername(username)}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Provisions the bootstrap admin when no admin exists yet. The password hash is
 * never overwritten, so re-running with a different ADMIN_PASSWORD is a no-op.
 */
export async function bootstrapAdmin(
  db: Db,
  config: AppConfig,
  logger?: BootstrapLogger,
): Promise<void> {
  if (countActiveAdmins(db) > 0) {
    logger?.info(
      { username: normalizeUsername(config.adminUsername) },
      "bootstrap admin already exists; skipped",
    );
    return;
  }
  if (!config.adminPassword) {
    throw new Error("数据库为空且未设置 ADMIN_PASSWORD，无法创建管理员");
  }

  const username = normalizeUsername(config.adminUsername);
  const passwordHash = await hashPassword(config.adminPassword);

  const inserted = db.transaction((tx) => {
    if (countActiveAdmins(tx) > 0) return false;
    const rows = tx
      .insert(users)
      .values({
        id: bootstrapAdminId(username),
        username,
        passwordHash,
        role: "admin",
        displayName: "管理员",
        createdAt: Date.now(),
      })
      .onConflictDoNothing()
      .returning({ id: users.id })
      .all();
    return rows.length > 0;
  });

  if (inserted) {
    logger?.info({ username }, "provisioned bootstrap admin");
  } else {
    logger?.info({ username }, "bootstrap admin already exists; skipped");
  }
}
