import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, gte, sql } from "drizzle-orm";
import * as s from "@/db/schema";
import { readAiConfig } from "@/server/ai/config";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { getFileStore } from "@/server/files/store";
import { pushConfig } from "@/server/push/config";
import { alertConfig } from "./alert";

type Env = Record<string, string | undefined>;
const HOUR_MS = 60 * 60 * 1000;

export type ErrorGroup = {
  source: string;
  route: string;
  errorClass: string;
  message: string;
  companyName: string | null;
  count: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

export type AiHealth = { total: number; ok: number; fallback: number; rateLimited: number; providerError: number; timeout: number; invalid: number; rejected: number };

export type Health = {
  errors: { day: ErrorGroup[]; week: ErrorGroup[]; dayTotal: number; weekTotal: number };
  ai: { day: AiHealth; week: AiHealth };
  database: { ok: boolean; latencyMs: number | null; driver: "postgres" | "pglite"; migrationsApplied: number | null; migrationsExpected: number | null; latestMigration: string | null };
  cron: { lastAt: Date | null; ok: boolean | null; configured: boolean };
  push: boolean;
  alert: boolean;
  /** Whether each setting is present: true / false only, never a value. */
  keys: { name: string; set: boolean; good: boolean }[];
  storage: { driver: string; ok: boolean };
};

const EMPTY_AI: AiHealth = { total: 0, ok: 0, fallback: 0, rateLimited: 0, providerError: 0, timeout: 0, invalid: 0, rejected: 0 };

/** The migration tags the app ships (drizzle/meta/_journal.json), or null when it cannot be read. */
async function journal(): Promise<string[] | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
    return raw.entries.map((e) => e.tag);
  } catch {
    return null;
  }
}

/**
 * The owner's health page (plan 4 F): error groups of the last 24 hours and 7 days across
 * companies, AI outcomes (fallbacks, rate limits, provider errors) from the usage log, the database
 * (reachable, latency, migrations applied), the last daily job, and which settings are present
 * (yes / no only). Owner only: a company admin gets `Forbidden`.
 */
export async function getHealth(ctx: Ctx, opts: { env?: Env; now?: Date } = {}): Promise<Health> {
  assertRole(ctx, ["owner"]);
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const dayAgo = new Date(now.getTime() - 24 * HOUR_MS);
  const weekAgo = new Date(now.getTime() - 7 * 24 * HOUR_MS);

  let dbOk = false;
  let latencyMs: number | null = null;
  try {
    const t0 = performance.now();
    await ctx.db.execute(sql`select 1`);
    latencyMs = Math.round(performance.now() - t0);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  let applied: number | null = null;
  try {
    const r = await ctx.db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    const rows = (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as { n: number }[];
    applied = Number(rows[0]?.n ?? 0);
  } catch {
    applied = null;
  }
  const tags = await journal();

  const groups = async (since: Date): Promise<ErrorGroup[]> => {
    const rows = await ctx.db
      .select({
        source: s.errorLog.source,
        route: s.errorLog.route,
        errorClass: s.errorLog.errorClass,
        message: s.errorLog.message,
        companyName: s.companies.name,
        count: sql<number>`sum(${s.errorLog.count})::int`,
        firstSeenAt: sql<Date>`min(${s.errorLog.firstSeenAt})`,
        lastSeenAt: sql<Date>`max(${s.errorLog.lastSeenAt})`,
      })
      .from(s.errorLog)
      .leftJoin(s.companies, eq(s.companies.id, s.errorLog.companyId))
      .where(gte(s.errorLog.lastSeenAt, since))
      .groupBy(s.errorLog.source, s.errorLog.route, s.errorLog.errorClass, s.errorLog.message, s.companies.name);
    return rows
      .map((r) => ({ ...r, firstSeenAt: new Date(r.firstSeenAt), lastSeenAt: new Date(r.lastSeenAt) }))
      .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime() || b.count - a.count)
      .slice(0, 50);
  };
  const ai = async (since: Date): Promise<AiHealth> => {
    const [r] = await ctx.db
      .select({
        total: sql<number>`count(*)::int`,
        ok: sql<number>`(count(*) filter (where ${s.aiUsage.outcome} = 'ok'))::int`,
        fallback: sql<number>`(count(*) filter (where ${s.aiUsage.fallback}))::int`,
        rateLimited: sql<number>`(count(*) filter (where ${s.aiUsage.outcome} = 'rate_limited'))::int`,
        providerError: sql<number>`(count(*) filter (where ${s.aiUsage.outcome} = 'provider_error'))::int`,
        timeout: sql<number>`(count(*) filter (where ${s.aiUsage.outcome} = 'timeout'))::int`,
        invalid: sql<number>`(count(*) filter (where ${s.aiUsage.outcome} in ('invalid_output', 'bad_request')))::int`,
        rejected: sql<number>`(count(*) filter (where ${s.aiUsage.outcome} = 'rejected'))::int`,
      })
      .from(s.aiUsage)
      .where(gte(s.aiUsage.createdAt, since));
    return r ?? { ...EMPTY_AI };
  };
  const [day, week, aiDay, aiWeek, [ops]] = await Promise.all([
    groups(dayAgo),
    groups(weekAgo),
    ai(dayAgo),
    ai(weekAgo),
    ctx.db.select({ lastCronAt: s.opsState.lastCronAt, lastCronOk: s.opsState.lastCronOk }).from(s.opsState).where(eq(s.opsState.id, 1)),
  ]);

  const aiConfig = readAiConfig(env);
  let storageOk = true;
  try {
    getFileStore(env);
  } catch {
    storageOk = false;
  }
  const isSet = (v: string | undefined) => typeof v === "string" && v.trim() !== "";
  const keys: Health["keys"] = [
    { name: "DATABASE_URL", set: isSet(env.DATABASE_URL), good: isSet(env.DATABASE_URL) },
    { name: "CRON_SECRET", set: isSet(env.CRON_SECRET), good: isSet(env.CRON_SECRET) },
    { name: "AI: Gemini", set: aiConfig.gemini.key !== null, good: aiConfig.gemini.key !== null },
    { name: "AI: Groq", set: aiConfig.groq.key !== null, good: true },
    { name: "AI: OpenRouter", set: aiConfig.openrouter.key !== null, good: true },
    { name: "Storage key (Supabase)", set: (env.STORAGE_DRIVER ?? "local") === "supabase" && storageOk, good: storageOk },
    { name: "VAPID (web push)", set: pushConfig(env) !== null, good: true },
    { name: "RESEND_API_KEY + ALERT_EMAIL", set: alertConfig(env) !== null, good: true },
    // A setup token left in place keeps the one-time page reachable until an owner exists; it should be deleted.
    { name: "SETUP_TOKEN (should be removed)", set: isSet(env.SETUP_TOKEN), good: !isSet(env.SETUP_TOKEN) },
    // Demo and test switches must never be on in production.
    { name: "Test switches (APP_TODAY, ALLOW_*, AI_PROVIDER=fake)", set: ["ALLOW_APP_TODAY", "ALLOW_DEMO_SEED", "ALLOW_LOCAL_DB", "ALLOW_AI_FAKE", "ALLOW_LOCAL_FILES"].some((k) => env[k] === "1") || env.AI_PROVIDER === "fake" || isSet(env.APP_TODAY), good: !(["ALLOW_APP_TODAY", "ALLOW_DEMO_SEED", "ALLOW_AI_FAKE"].some((k) => env[k] === "1") || env.AI_PROVIDER === "fake") },
  ];

  return {
    errors: { day, week, dayTotal: day.reduce((a, g) => a + g.count, 0), weekTotal: week.reduce((a, g) => a + g.count, 0) },
    ai: { day: aiDay, week: aiWeek },
    database: {
      ok: dbOk,
      latencyMs,
      driver: isSet(env.DATABASE_URL) ? "postgres" : "pglite",
      migrationsApplied: applied,
      migrationsExpected: tags?.length ?? null,
      latestMigration: tags?.at(-1) ?? null,
    },
    cron: { lastAt: ops?.lastCronAt ?? null, ok: ops?.lastCronOk ?? null, configured: isSet(env.CRON_SECRET) },
    push: pushConfig(env) !== null,
    alert: alertConfig(env) !== null,
    keys,
    storage: { driver: env.STORAGE_DRIVER || "local", ok: storageOk },
  };
}
