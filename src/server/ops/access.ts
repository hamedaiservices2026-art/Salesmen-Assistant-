import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { setActive } from "@/server/admin/users";
import { createInvite } from "@/server/auth/invites";
import { assertRole, type Role } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";

/** What an admin reviews: his company's people. What the owner reviews: every admin and owner account. */
const ADMIN_SCOPE = ["rep", "supervisor", "admin"] as const satisfies readonly Role[];
const OWNER_SCOPE = ["admin", "owner"] as const satisfies readonly Role[];

export type AccessRow = {
  id: string;
  name: string;
  login: string;
  role: Role;
  companyName: string;
  active: boolean;
  erased: boolean;
  lastSignInAt: Date | null;
  /** Sessions still valid now (signed-in devices). */
  sessions: number;
  self: boolean;
};

const scopeOf = (ctx: Ctx) => (ctx.role === "owner" ? OWNER_SCOPE : ADMIN_SCOPE);

/** The accounts the caller may review: an admin his company's reps, supervisors and admins; the owner every admin and owner. */
export async function listAccess(ctx: Ctx, now: Date = new Date()): Promise<AccessRow[]> {
  assertRole(ctx, ["admin", "owner"]);
  const where =
    ctx.role === "owner"
      ? inArray(s.users.role, [...OWNER_SCOPE])
      : and(eq(s.users.companyId, ctx.companyId), inArray(s.users.role, [...ADMIN_SCOPE]));
  const rows = await ctx.db
    .select({
      id: s.users.id,
      name: s.users.name,
      login: s.users.login,
      role: s.users.role,
      companyName: s.companies.name,
      active: s.users.active,
      erasedAt: s.users.erasedAt,
      lastSignInAt: s.users.lastSignInAt,
      sessions: sql<number>`(select count(*)::int from ${s.sessions} where ${s.sessions.userId} = ${s.users.id} and ${s.sessions.expiresAt} > ${now.toISOString()}::timestamptz)`,
    })
    .from(s.users)
    .innerJoin(s.companies, eq(s.companies.id, s.users.companyId))
    .where(where);
  const order: Record<Role, number> = { owner: 0, admin: 1, supervisor: 2, rep: 3 };
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      login: r.login,
      role: r.role,
      companyName: r.companyName,
      active: r.active,
      erased: r.erasedAt !== null,
      lastSignInAt: r.lastSignInAt,
      sessions: r.sessions,
      self: r.id === ctx.userId,
    }))
    .sort((a, b) => Number(b.active) - Number(a.active) || order[a.role] - order[b.role] || a.companyName.localeCompare(b.companyName) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The target account when the caller may act on it (same rules as the list), locked for the change. */
async function target(tx: Db, ctx: Ctx, userId: string) {
  const where =
    ctx.role === "owner"
      ? and(eq(s.users.id, userId), inArray(s.users.role, [...OWNER_SCOPE]))
      : and(eq(s.users.id, userId), eq(s.users.companyId, ctx.companyId), inArray(s.users.role, [...ADMIN_SCOPE]));
  const [row] = await tx
    .select({ id: s.users.id, companyId: s.users.companyId, role: s.users.role, active: s.users.active, erasedAt: s.users.erasedAt })
    .from(s.users)
    .where(where)
    .for("update");
  return row;
}

async function audit(tx: Db, ctx: Ctx, companyId: string, action: "sign_out_everywhere" | "disable" | "enable" | "new_link", targetUserId: string, detail: Record<string, string | number | boolean | null> = {}) {
  await tx.insert(s.auditLog).values({ id: randomUUID(), companyId, actorId: ctx.userId, actorRole: ctx.role, action, targetUserId, detail });
}

export type AccessResult = { ok: true; signedOut?: number } | { ok: false; error: "not_found" | "self" | "last_admin" | "last_owner" | "erased" };

/**
 * Ends every session of the account (all its devices). The account stays usable: its owner signs
 * in again with his PIN or password. Not the caller's own account (he has "sign out" for that).
 */
export async function signOutEverywhere(ctx: Ctx, userId: string): Promise<AccessResult> {
  assertRole(ctx, ["admin", "owner"]);
  return ctx.db.transaction(async (tx) => {
    const t = await target(tx as unknown as Db, ctx, userId);
    if (!t) return { ok: false as const, error: "not_found" as const };
    if (t.id === ctx.userId) return { ok: false as const, error: "self" as const };
    const gone = await tx.delete(s.sessions).where(and(eq(s.sessions.userId, t.id), eq(s.sessions.companyId, t.companyId))).returning({ id: s.sessions.id });
    await audit(tx as unknown as Db, ctx, t.companyId, "sign_out_everywhere", t.id, { sessions: gone.length });
    return { ok: true as const, signedOut: gone.length };
  });
}

/**
 * Turns an account off (its sessions end and its unused links are voided) or back on; reversible,
 * the PIN or password is kept. An admin acts on his company's people with the user screen's rules
 * (never himself, never the company's last active admin). The owner acts on admin and owner
 * accounts of every company: never himself, never the last active owner. An account whose personal
 * data was deleted cannot be turned back on. Audited.
 */
export async function setAccountActive(ctx: Ctx, userId: string, active: boolean): Promise<AccessResult> {
  assertRole(ctx, ["admin", "owner"]);
  if (ctx.role === "admin") {
    const [row] = await ctx.db
      .select({ erasedAt: s.users.erasedAt })
      .from(s.users)
      .where(and(eq(s.users.id, userId), eq(s.users.companyId, ctx.companyId), inArray(s.users.role, [...ADMIN_SCOPE])));
    if (!row) return { ok: false, error: "not_found" };
    if (row.erasedAt !== null) return { ok: false, error: "erased" };
    const r = await setActive(ctx, userId, active);
    if (!r.ok) return r;
    await audit(ctx.db, ctx, ctx.companyId, active ? "enable" : "disable", userId);
    return { ok: true };
  }
  return ctx.db.transaction(async (tx) => {
    const t = await target(tx as unknown as Db, ctx, userId);
    if (!t) return { ok: false as const, error: "not_found" as const };
    if (t.id === ctx.userId) return { ok: false as const, error: "self" as const };
    if (t.erasedAt !== null) return { ok: false as const, error: "erased" as const };
    if (!active && t.role === "owner") {
      const others = await tx
        .select({ id: s.users.id })
        .from(s.users)
        .where(and(eq(s.users.role, "owner"), eq(s.users.active, true), ne(s.users.id, t.id)))
        .for("update");
      if (others.length === 0) return { ok: false as const, error: "last_owner" as const };
    }
    const now = new Date();
    await tx.update(s.users).set({ active, updatedAt: now }).where(eq(s.users.id, t.id));
    if (!active) {
      await tx.delete(s.sessions).where(eq(s.sessions.userId, t.id));
      await tx
        .update(s.invites)
        .set({ usedAt: now, updatedAt: now })
        .where(and(eq(s.invites.userId, t.id), isNull(s.invites.usedAt), gt(s.invites.expiresAt, now)));
    }
    await audit(tx as unknown as Db, ctx, t.companyId, active ? "enable" : "disable", t.id);
    return { ok: true as const };
  });
}

export type AuditRow = { action: string; actorRole: Role; targetUserId: string | null; createdAt: Date };

/** The latest account actions of the caller's company (admin), or of every company (owner). Ids and codes only. */
export async function recentAudit(ctx: Ctx, limit = 20): Promise<AuditRow[]> {
  assertRole(ctx, ["admin", "owner"]);
  const q = ctx.db
    .select({ action: s.auditLog.action, actorRole: s.auditLog.actorRole, targetUserId: s.auditLog.targetUserId, createdAt: s.auditLog.createdAt })
    .from(s.auditLog);
  const rows = await (ctx.role === "owner" ? q : q.where(eq(s.auditLog.companyId, ctx.companyId))).orderBy(sql`${s.auditLog.createdAt} desc`).limit(limit);
  return rows;
}

/**
 * The owner's new sign-in link for a company admin (a lost password, or after a restore, where no
 * password is copied). The admin's earlier unused links are voided; his current password keeps
 * working until the link is used. Owner only; active, not erased admin accounts only. Audited.
 * The token is returned once and only its hash is stored.
 */
export async function issueAdminLink(ctx: Ctx, userId: string): Promise<{ ok: true; token: string } | { ok: false; error: "not_found" }> {
  assertRole(ctx, ["owner"]);
  return ctx.db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    const [t] = await tx
      .select({ id: s.users.id, companyId: s.users.companyId })
      .from(s.users)
      .where(and(eq(s.users.id, userId), eq(s.users.role, "admin"), eq(s.users.active, true), isNull(s.users.erasedAt)))
      .for("update");
    if (!t) return { ok: false as const, error: "not_found" as const };
    const now = new Date();
    await tx.update(s.invites).set({ usedAt: now, updatedAt: now }).where(and(eq(s.invites.userId, t.id), isNull(s.invites.usedAt)));
    const token = await createInvite(tx, t.id, now);
    await audit(tx, ctx, t.companyId, "new_link", t.id);
    return { ok: true as const, token };
  });
}
