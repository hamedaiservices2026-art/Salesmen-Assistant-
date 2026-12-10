import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";

/** The name an erased person's row keeps, so his closed figures still add up under one label. */
export const FORMER_REP_NAME = "Former rep";

export type EraseResult =
  | { ok: true; counts: Record<string, number> }
  | { ok: false; error: "not_found" | "confirm" | "self" };

/**
 * Deletes a rep's (or supervisor's) personal data on request, for an admin of his company:
 * - his name becomes "Former rep" and his login a random `former-…` one; PIN, password, lock
 *   counters, AI notice, last sign-in and supervisor link are cleared; the account is turned off;
 * - his sessions, invite links, push subscriptions and preferences, notifications, assistant
 *   conversation, AI draft receipts and close-sync keys are deleted; his photos are marked deleted
 *   (the photo sweep removes the files); the free-text note on his closes is cleared;
 * - his confirmed closes, their lines and returns, his targets, coverage counts and MSL visits stay,
 *   under the "Former rep" row, so company totals and statements do not change.
 * `confirmLogin` must equal his current login (the admin types it). Another company's id, an admin,
 * an owner or an already erased row is `not_found`. One transaction; one audit-log row (ids and counts only).
 */
export async function erasePersonalData(ctx: Ctx, userId: string, confirmLogin: string, now: Date = new Date()): Promise<EraseResult> {
  assertRole(ctx, ["admin"]);
  return ctx.db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    const [user] = await tx
      .select({ id: s.users.id, login: s.users.login })
      .from(s.users)
      .where(and(eq(s.users.id, userId), eq(s.users.companyId, ctx.companyId), inArray(s.users.role, ["rep", "supervisor"]), isNull(s.users.erasedAt)))
      .for("update");
    if (!user) return { ok: false as const, error: "not_found" as const };
    if (user.id === ctx.userId) return { ok: false as const, error: "self" as const };
    if (typeof confirmLogin !== "string" || confirmLogin.trim().toLowerCase() !== user.login) return { ok: false as const, error: "confirm" as const };

    const own = <T extends { userId: unknown; companyId: unknown }>(t: T) => and(eq(t.userId as never, user.id), eq(t.companyId as never, ctx.companyId));
    const counts: Record<string, number> = {};
    const n = async (key: string, p: Promise<{ id: unknown }[]>) => {
      counts[key] = (await p).length;
    };
    await n("sessions", tx.delete(s.sessions).where(own(s.sessions)).returning({ id: s.sessions.id }));
    await n("invites", tx.delete(s.invites).where(own(s.invites)).returning({ id: s.invites.id }));
    await n("pushSubscriptions", tx.delete(s.pushSubscriptions).where(own(s.pushSubscriptions)).returning({ id: s.pushSubscriptions.id }));
    await n("pushPrefs", tx.delete(s.pushPrefs).where(own(s.pushPrefs)).returning({ id: s.pushPrefs.userId }));
    await n("notifications", tx.delete(s.notifications).where(own(s.notifications)).returning({ id: s.notifications.id }));
    await n("assistantMessages", tx.delete(s.assistantMessages).where(own(s.assistantMessages)).returning({ id: s.assistantMessages.id }));
    await n("drafts", tx.delete(s.aiDrafts).where(own(s.aiDrafts)).returning({ id: s.aiDrafts.id }));
    await n("closeSubmissions", tx.delete(s.closeSubmissions).where(own(s.closeSubmissions)).returning({ id: s.closeSubmissions.id }));
    await n("photos", tx.update(s.files).set({ deletedAt: now }).where(and(own(s.files), isNull(s.files.deletedAt))).returning({ id: s.files.id }));
    await n("notes", tx.update(s.dailyCloses).set({ note: null }).where(and(own(s.dailyCloses))).returning({ id: s.dailyCloses.id }));
    // Reps he supervised (a supervisor) keep working, with no supervisor.
    await tx.update(s.users).set({ supervisorId: null, updatedAt: now }).where(and(eq(s.users.supervisorId, user.id), eq(s.users.companyId, ctx.companyId)));
    await tx
      .update(s.users)
      .set({
        name: FORMER_REP_NAME,
        login: `former-${randomBytes(6).toString("hex")}`,
        pinHash: null,
        passwordHash: null,
        failedAttempts: 0,
        failedAt: null,
        lockedUntil: null,
        active: false,
        supervisorId: null,
        aiNoticeVersion: 0,
        aiNoticeAt: null,
        lastSignInAt: null,
        erasedAt: now,
        updatedAt: now,
      })
      .where(and(eq(s.users.id, user.id), eq(s.users.companyId, ctx.companyId)));
    await tx.insert(s.auditLog).values({
      id: randomUUID(),
      companyId: ctx.companyId,
      actorId: ctx.userId,
      actorRole: ctx.role,
      action: "erase_personal_data",
      targetUserId: user.id,
      detail: { ...counts },
      createdAt: now,
    });
    return { ok: true as const, counts };
  });
}

/** The company's reps and supervisors whose data can still be erased (for the admin's form). */
export async function erasableUsers(ctx: Ctx): Promise<{ id: string; name: string; login: string; role: "rep" | "supervisor"; active: boolean }[]> {
  assertRole(ctx, ["admin"]);
  const rows = await ctx.db
    .select({ id: s.users.id, name: s.users.name, login: s.users.login, role: s.users.role, active: s.users.active })
    .from(s.users)
    .where(and(eq(s.users.companyId, ctx.companyId), inArray(s.users.role, ["rep", "supervisor"]), isNull(s.users.erasedAt)));
  return rows
    .map((r) => ({ ...r, role: r.role as "rep" | "supervisor" }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar") || a.id.localeCompare(b.id));
}
