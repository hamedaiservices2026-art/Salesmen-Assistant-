import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";

export type Retention = { draftDays: number; usageDays: number; errorDays: number };

export const RETENTION_DEFAULTS: Retention = { draftDays: 14, usageDays: 90, errorDays: 30 };
/** The allowed range of each choice (the database checks the same). */
export const RETENTION_RANGE: Record<keyof Retention, [number, number]> = { draftDays: [1, 30], usageDays: [7, 90], errorDays: [7, 30] };
const SWEEP_BATCH = 1000;

/** The caller's company's retention choices, or the defaults (admins only). */
export async function getRetention(ctx: Ctx): Promise<Retention> {
  assertRole(ctx, ["admin"]);
  const [row] = await ctx.db
    .select({ draftDays: s.retentionSettings.draftDays, usageDays: s.retentionSettings.usageDays, errorDays: s.retentionSettings.errorDays })
    .from(s.retentionSettings)
    .where(eq(s.retentionSettings.companyId, ctx.companyId));
  return row ?? { ...RETENTION_DEFAULTS };
}

export type SetRetentionResult = { ok: true } | { ok: false; errors: Partial<Record<keyof Retention, "invalid">> };

/** Saves the caller's company's retention choices (admins only); each must be a whole number in its range. Audited. */
export async function setRetention(ctx: Ctx, input: Record<keyof Retention, unknown>): Promise<SetRetentionResult> {
  assertRole(ctx, ["admin"]);
  const errors: Partial<Record<keyof Retention, "invalid">> = {};
  const value = {} as Retention;
  for (const key of Object.keys(RETENTION_RANGE) as (keyof Retention)[]) {
    const raw = input[key];
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,3}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    const [min, max] = RETENTION_RANGE[key];
    if (!Number.isInteger(n) || n < min || n > max) errors[key] = "invalid";
    else value[key] = n;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const now = new Date();
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(s.retentionSettings)
      .values({ companyId: ctx.companyId, ...value, updatedBy: ctx.userId, updatedAt: now })
      .onConflictDoUpdate({ target: s.retentionSettings.companyId, set: { ...value, updatedBy: ctx.userId, updatedAt: now } });
    await tx.insert(s.auditLog).values({
      id: randomUUID(),
      companyId: ctx.companyId,
      actorId: ctx.userId,
      actorRole: ctx.role,
      action: "retention_change",
      targetUserId: null,
      detail: { ...value },
    });
  });
  return { ok: true };
}

/** `now` minus the company's `column` days (or `fallback` without a row), as SQL. */
const cutoff = (now: Date, companyCol: unknown, column: "draft_days" | "usage_days", fallback: number | null) => {
  const chosen = sql`(select ${sql.raw(`"${column}"`)} from ${s.retentionSettings} where ${s.retentionSettings.companyId} = ${companyCol})`;
  // Without a fallback a company with no row matches nothing (its rows are left to the global sweeps).
  return sql`${now.toISOString()}::timestamptz - make_interval(days => ${fallback === null ? chosen : sql`coalesce(${chosen}, ${fallback})`})`;
};

/**
 * Applies each company's retention choices (system maintenance, across companies), at most 1000
 * rows per kind per call, and returns how many rows it acted on:
 * - report photos (the content a close draft was read from) taken more than `draft_days` ago are
 *   soft-deleted, so the photo sweep that runs next removes the bytes and the row;
 * - AI draft receipts made more than `draft_days` ago are deleted;
 * - AI usage rows older than a company's own `usage_days` are deleted (without a choice, the global
 *   90-day sweep applies).
 */
export async function sweepCompanyRetention(db: Db, now: Date): Promise<number> {
  const photos = db
    .select({ id: s.files.id })
    .from(s.files)
    .where(and(eq(s.files.kind, "report"), isNull(s.files.deletedAt), sql`${s.files.createdAt} < ${cutoff(now, s.files.companyId, "draft_days", RETENTION_DEFAULTS.draftDays)}`))
    .limit(SWEEP_BATCH);
  const marked = await db.update(s.files).set({ deletedAt: now }).where(inArray(s.files.id, photos)).returning({ id: s.files.id });

  const drafts = db
    .select({ id: s.aiDrafts.id })
    .from(s.aiDrafts)
    .where(sql`${s.aiDrafts.createdAt} < ${cutoff(now, s.aiDrafts.companyId, "draft_days", RETENTION_DEFAULTS.draftDays)}`)
    .limit(SWEEP_BATCH);
  const gone = await db.delete(s.aiDrafts).where(inArray(s.aiDrafts.id, drafts)).returning({ id: s.aiDrafts.id });

  const usage = db
    .select({ id: s.aiUsage.id })
    .from(s.aiUsage)
    .where(sql`${s.aiUsage.createdAt} < ${cutoff(now, s.aiUsage.companyId, "usage_days", null)}`)
    .limit(SWEEP_BATCH);
  const usageGone = await db.delete(s.aiUsage).where(inArray(s.aiUsage.id, usage)).returning({ id: s.aiUsage.id });

  return marked.length + gone.length + usageGone.length;
}
