import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/db/schema";
import { PIN_ROLES, assertOwnContext, assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";

/** Which notifications the user wants (each on until he turns it off; nothing is sent without a subscription). */
export type PushPrefs = { closeReminder: boolean; teamAlert: boolean; morningBrief: boolean };
export const DEFAULT_PREFS: PushPrefs = { closeReminder: true, teamAlert: true, morningBrief: true };

/** Devices kept per user; the oldest goes beyond this. */
export const SUBSCRIPTIONS_PER_USER = 5;

const B64URL = /^[A-Za-z0-9_-]+=*$/;
const Subscription = z.object({
  endpoint: z
    .string()
    .max(2048)
    .refine((u) => {
      try {
        return new URL(u).protocol === "https:";
      } catch {
        return false;
      }
    }),
  keys: z.object({
    p256dh: z.string().min(80).max(100).regex(B64URL),
    auth: z.string().min(16).max(32).regex(B64URL),
  }),
});

/**
 * Stores the browser's push subscription for the signed-in rep or supervisor (his own session
 * only). The endpoint is unique: a phone handed to another rep follows whoever subscribed last.
 * At most `SUBSCRIPTIONS_PER_USER` devices are kept per user.
 */
export async function saveSubscription(ctx: Ctx, input: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" }> {
  assertRole(ctx, PIN_ROLES);
  assertOwnContext(ctx);
  const parsed = Subscription.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { endpoint, keys } = parsed.data;
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(s.pushSubscriptions)
      .values({ id: randomUUID(), companyId: ctx.companyId, userId: ctx.userId, endpoint, p256dh: keys.p256dh, auth: keys.auth })
      .onConflictDoUpdate({
        target: s.pushSubscriptions.endpoint,
        set: { companyId: ctx.companyId, userId: ctx.userId, p256dh: keys.p256dh, auth: keys.auth, createdAt: new Date() },
      });
    const mine = await tx
      .select({ id: s.pushSubscriptions.id })
      .from(s.pushSubscriptions)
      .where(and(eq(s.pushSubscriptions.companyId, ctx.companyId), eq(s.pushSubscriptions.userId, ctx.userId)))
      .orderBy(asc(s.pushSubscriptions.createdAt), asc(s.pushSubscriptions.id));
    const extra = mine.slice(0, Math.max(0, mine.length - SUBSCRIPTIONS_PER_USER)).map((r) => r.id);
    if (extra.length > 0) await tx.delete(s.pushSubscriptions).where(inArray(s.pushSubscriptions.id, extra));
  });
  return { ok: true };
}

/** Removes one of the caller's own subscriptions (another user's endpoint is left alone). */
export async function removeSubscription(ctx: Ctx, endpoint: unknown): Promise<void> {
  assertRole(ctx, PIN_ROLES);
  assertOwnContext(ctx);
  if (typeof endpoint !== "string" || endpoint.length > 2048) return;
  await ctx.db
    .delete(s.pushSubscriptions)
    .where(and(eq(s.pushSubscriptions.endpoint, endpoint), eq(s.pushSubscriptions.companyId, ctx.companyId), eq(s.pushSubscriptions.userId, ctx.userId)));
}

export async function getPushPrefs(ctx: Ctx): Promise<PushPrefs> {
  assertRole(ctx, PIN_ROLES);
  const [row] = await ctx.db
    .select({ closeReminder: s.pushPrefs.closeReminder, teamAlert: s.pushPrefs.teamAlert, morningBrief: s.pushPrefs.morningBrief })
    .from(s.pushPrefs)
    .where(and(eq(s.pushPrefs.userId, ctx.userId), eq(s.pushPrefs.companyId, ctx.companyId)));
  return row ?? { ...DEFAULT_PREFS };
}

export async function setPushPrefs(ctx: Ctx, prefs: PushPrefs): Promise<void> {
  assertRole(ctx, PIN_ROLES);
  assertOwnContext(ctx);
  const values = { closeReminder: prefs.closeReminder === true, teamAlert: prefs.teamAlert === true, morningBrief: prefs.morningBrief === true };
  await ctx.db
    .insert(s.pushPrefs)
    .values({ userId: ctx.userId, companyId: ctx.companyId, ...values })
    .onConflictDoUpdate({ target: s.pushPrefs.userId, set: { ...values, updatedAt: new Date() }, setWhere: eq(s.pushPrefs.companyId, ctx.companyId) });
}
