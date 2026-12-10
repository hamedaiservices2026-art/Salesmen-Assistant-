import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { Forbidden, type Role } from "@/server/auth/roles";
import { createSession, getSessionUser } from "@/server/auth/sessions";
import { issueInvite, setActive } from "@/server/admin/users";
import { issueAdminLink, listAccess, recentAudit, setAccountActive, signOutEverywhere } from "./access";
import { acceptAdminInvite } from "@/server/auth/invites";
import { alertConfig, alertEmail, maybeSendAlert, recordCronRun, type Mailer } from "./alert";
import { erasableUsers, erasePersonalData, FORMER_REP_NAME } from "./erase";
import { errorClass, hourOf, recordError, routePattern, scrubMessage, sweepErrors } from "./error-log";
import { getHealth } from "./health";
import { isControlFlow, sessionTokenOf, sourceOf } from "./request-error";
import { getRetention, setRetention, sweepCompanyRetention } from "./retention";

let db: Db;
let seed: SeedResult;

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const ctxOf = (userId: string, role: Role, companyId = "demo-co"): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const admin = () => ctxOf(seed.adminId, "admin");
const owner = () => ctxOf(seed.ownerId, "owner", "platform");
const rep = () => ctxOf("ahmed", "rep");
const sami = () => ctxOf("sami", "supervisor");

async function otherAdmin(): Promise<Ctx> {
  await db.insert(s.users).values({ id: "other-admin", companyId: "other-co", role: "admin", name: "Other Admin", login: "admin@other.test" });
  return ctxOf("other-admin", "admin", "other-co");
}

const NOW = new Date("2026-12-10T10:30:00Z");
const DAY = 86_400_000;

describe("error log: what is kept", () => {
  it("scrubs quoted values, key details, emails, urls, ids and digits, and cuts to 160", () => {
    const m = scrubMessage(
      `duplicate key value violates unique constraint "users_login_unique" Key (login)=(ahmed) for ali@example.com at https://x.supabase.co/rest/v1/files?token=abc 0123456789abcdef0123456789 id 4f1c2b3a-1111-2222-3333-444455556666 amount 12500`,
    );
    expect(m).not.toMatch(/ahmed|ali@|example|token|abc|12500|4f1c|users_login/);
    expect(m).toContain("duplicate key value violates unique constraint");
    expect(m).toContain("<url x.supabase.co>");
    expect(scrubMessage("ab ".repeat(200)).length).toBe(160);
    expect(scrubMessage(undefined)).toBe("");
    expect(scrubMessage("no rep أحمد here")).toBe("no rep … here");
    expect(scrubMessage("connect postgres://postgres.ref:pa55word@db.example.co:5432/postgres failed")).toBe("connect <url db.example.co> failed");
  });

  it("keeps a route pattern without query, ids or tokens", () => {
    expect(routePattern("/admin/invite/abcDEF123_-xyzxyzxyzxyzxyz?x=1")).toBe("/admin/invite/:id");
    expect(routePattern("/app/history/2026-11")).toBe("/app/history/:id");
    expect(routePattern("/admin/(console)/users")).toBe("/admin/(console)/users");
    expect(routePattern("/files/[id]")).toBe("/files/[id]");
    expect(routePattern("https://host/app/close?date=2026-11-12")).toBe("/app/close");
  });

  it("takes a class name only when it looks like one", () => {
    expect(errorClass(new TypeError("x"))).toBe("TypeError");
    expect(errorClass("a string with data")).toBe("NonError");
    const e = new Error("x");
    e.name = "bad name with spaces";
    expect(errorClass(e)).toBe("Error");
  });

  it("counts one group per hour, falls back to no company for an unknown one, and never throws", async () => {
    await recordError(db, { source: "action", route: "/app/close", error: new Error("boom 1"), companyId: "demo-co" }, NOW);
    await recordError(db, { source: "action", route: "/app/close", error: new Error("boom 2"), companyId: "demo-co" }, new Date(NOW.getTime() + 60_000));
    await recordError(db, { source: "action", route: "/app/close", error: new Error("boom 3"), companyId: "demo-co" }, new Date(NOW.getTime() + 3_600_000));
    await recordError(db, { source: "render", route: "/x", error: new Error("y"), companyId: "no-such-company" }, NOW);
    const rows = await db.select().from(s.errorLog).orderBy(s.errorLog.hour, s.errorLog.route);
    expect(rows.map((r) => [r.route, r.count, r.companyId, r.message])).toEqual([
      ["/app/close", 2, "demo-co", "boom #"],
      ["/x", 1, null, "y"],
      ["/app/close", 1, "demo-co", "boom #"],
    ]);
    expect(rows[0]!.hour.toISOString()).toBe(hourOf(NOW).toISOString());
    const broken = { insert: () => { throw new Error("db down"); } } as unknown as Db;
    await expect(recordError(broken, { source: "job", route: "/", error: new Error("z") })).resolves.toBeUndefined();
  });

  it("is pruned after 30 days, or after the company's own choice", async () => {
    await recordError(db, { source: "job", route: "/a", error: new Error("old platform") }, new Date(NOW.getTime() - 31 * DAY));
    await recordError(db, { source: "job", route: "/b", error: new Error("recent platform") }, new Date(NOW.getTime() - 20 * DAY));
    await recordError(db, { source: "job", route: "/c", error: new Error("demo"), companyId: "demo-co" }, new Date(NOW.getTime() - 10 * DAY));
    await setRetention(admin(), { draftDays: 14, usageDays: 90, errorDays: 7 });
    expect(await sweepErrors(db, NOW)).toBe(2);
    expect((await db.select({ route: s.errorLog.route }).from(s.errorLog)).map((r) => r.route)).toEqual(["/b"]);
  });

  it("request helpers: the session token from a cookie header, control-flow signals ignored", () => {
    expect(sessionTokenOf("a=1; session=tok%2Ben; last_login=ahmed")).toBe("tok+en");
    expect(sessionTokenOf(undefined)).toBeNull();
    expect(isControlFlow(Object.assign(new Error("x"), { digest: "NEXT_REDIRECT;replace;/admin" }))).toBe(true);
    expect(isControlFlow(Object.assign(new Error("x"), { digest: "12345" }))).toBe(false);
    expect(sourceOf("action")).toBe("action");
    expect(sourceOf("proxy")).toBe("route");
  });
});

describe("alert email", () => {
  const env = { RESEND_API_KEY: "re_test_secret_value", ALERT_EMAIL: "owner@example.test" };

  it("is off without both settings, and silent", async () => {
    expect(alertConfig({})).toBeNull();
    expect(alertConfig({ RESEND_API_KEY: "x" })).toBeNull();
    expect(alertConfig({ RESEND_API_KEY: "x", ALERT_EMAIL: "not an email" })).toBeNull();
    const mailer = vi.fn<Mailer>(async () => true);
    await recordError(db, { source: "job", route: "/a", error: new Error("x") }, NOW);
    expect(await maybeSendAlert(db, NOW, { env: {}, mailer })).toBe("off");
    expect(mailer).not.toHaveBeenCalled();
  });

  it("sends at most one email an hour, only for new groups, with no message text or user data", async () => {
    const mailer = vi.fn<Mailer>(async () => true);
    expect(await maybeSendAlert(db, NOW, { env, mailer })).toBe("none");
    await recordError(db, { source: "action", route: "/app/close", error: new TypeError("secret detail of ahmed"), companyId: "demo-co" }, NOW);
    expect(await maybeSendAlert(db, NOW, { env, mailer })).toBe("sent");
    expect(mailer).toHaveBeenCalledTimes(1);
    const mail = mailer.mock.calls[0]![1];
    expect(mail.text).toContain("TypeError (action) at /app/close: 1");
    expect(`${mail.subject}\n${mail.text}`).not.toMatch(/secret|ahmed|demo|re_test/);
    // the same group again: nothing new
    await recordError(db, { source: "action", route: "/app/close", error: new TypeError("secret detail of ahmed"), companyId: "demo-co" }, new Date(NOW.getTime() + 60_000));
    expect(await maybeSendAlert(db, new Date(NOW.getTime() + 2 * 3_600_000), { env, mailer })).toBe("none");
    // a new group within the hour: throttled; after the hour: sent
    await recordError(db, { source: "cron", route: "/api/cron/daily/push", error: new Error("x") }, new Date(NOW.getTime() + 60_000));
    expect(await maybeSendAlert(db, new Date(NOW.getTime() + 30 * 60_000), { env, mailer })).toBe("throttled");
    expect(await maybeSendAlert(db, new Date(NOW.getTime() + 61 * 60_000), { env, mailer })).toBe("sent");
    expect(mailer).toHaveBeenCalledTimes(2);
  });

  it("caps the list at 20 groups", () => {
    const groups = Array.from({ length: 25 }, (_, i) => ({ source: "job", route: `/r${i}`, errorClass: "Error", count: 1 }));
    expect(alertEmail(groups).text).toContain("and 5 more");
  });
});

describe("retention settings", () => {
  it("defaults, validation, admin only, audited", async () => {
    expect(await getRetention(admin())).toEqual({ draftDays: 14, usageDays: 90, errorDays: 30 });
    expect(await setRetention(admin(), { draftDays: 0, usageDays: 91, errorDays: "x" })).toEqual({ ok: false, errors: { draftDays: "invalid", usageDays: "invalid", errorDays: "invalid" } });
    expect(await setRetention(admin(), { draftDays: "7", usageDays: 30, errorDays: 14 })).toEqual({ ok: true });
    expect(await getRetention(admin())).toEqual({ draftDays: 7, usageDays: 30, errorDays: 14 });
    for (const c of [rep(), sami(), owner()]) {
      await expect(setRetention(c, { draftDays: 7, usageDays: 30, errorDays: 14 })).rejects.toBeInstanceOf(Forbidden);
      await expect(getRetention(c)).rejects.toBeInstanceOf(Forbidden);
    }
    const other = await otherAdmin();
    expect(await getRetention(other)).toEqual({ draftDays: 14, usageDays: 90, errorDays: 30 });
    const audit = await db.select().from(s.auditLog);
    expect(audit.map((a) => [a.companyId, a.action, a.actorId])).toEqual([["demo-co", "retention_change", seed.adminId]]);
  });

  it("the daily sweep marks old report photos, deletes old receipts and usage by each company's choice", async () => {
    const file = (id: string, companyId: string, userId: string, kind: "report" | "return", createdAt: Date) => ({
      id: id.repeat(32), companyId, userId, kind, date: "2026-11-20", storageKey: `${companyId}/${id}.jpg`, bytes: 1, width: 1, height: 1, createdAt, attachedAt: createdAt,
    });
    await db.insert(s.files).values([
      file("a", "demo-co", "ahmed", "report", new Date(NOW.getTime() - 15 * DAY)), // past 14 days: marked
      file("b", "demo-co", "ahmed", "report", new Date(NOW.getTime() - 5 * DAY)), // kept
      file("c", "demo-co", "ahmed", "return", new Date(NOW.getTime() - 40 * DAY)), // returns are not draft content
      file("d", "other-co", "other-rep", "report", new Date(NOW.getTime() - 15 * DAY)), // other company keeps 20 days
    ]);
    await db.insert(s.retentionSettings).values({ companyId: "other-co", draftDays: 20, usageDays: 7, errorDays: 30 });
    const usage = (id: string, companyId: string, userId: string, createdAt: Date) => ({ id, companyId, userId, kind: "chat" as const, feature: "assistant" as const, outcome: "ok" as const, attempts: 1, fallback: false, latencyMs: 1, createdAt });
    await db.insert(s.aiUsage).values([
      usage("u-demo", "demo-co", "ahmed", new Date(NOW.getTime() - 30 * DAY)), // no choice: left to the 90-day sweep
      usage("u-other", "other-co", "other-rep", new Date(NOW.getTime() - 8 * DAY)), // other chose 7: deleted
    ]);
    expect(await sweepCompanyRetention(db, NOW)).toBe(2);
    const deleted = (await db.select({ id: s.files.id, deletedAt: s.files.deletedAt }).from(s.files)).filter((f) => f.deletedAt !== null).map((f) => f.id[0]);
    expect(deleted).toEqual(["a"]);
    expect((await db.select({ id: s.aiUsage.id }).from(s.aiUsage)).map((u) => u.id)).toEqual(["u-demo"]);
  });
});

describe("access review", () => {
  it("records the last sign-in", async () => {
    await createSession(db, "ahmed", NOW);
    const [u] = await db.select({ at: s.users.lastSignInAt }).from(s.users).where(eq(s.users.id, "ahmed"));
    expect(u!.at?.toISOString()).toBe(NOW.toISOString());
  });

  it("an admin sees his company's people only; the owner sees admin and owner accounts only", async () => {
    await otherAdmin();
    const mine = await listAccess(admin());
    expect(mine.every((r) => r.companyName === mine[0]!.companyName)).toBe(true);
    expect(mine.map((r) => r.id)).toContain("ahmed");
    expect(mine.map((r) => r.id)).not.toContain("other-admin");
    expect(mine.map((r) => r.role)).not.toContain("owner");
    const all = await listAccess(owner());
    expect(new Set(all.map((r) => r.role))).toEqual(new Set(["admin", "owner"]));
    expect(all.map((r) => r.id)).toEqual(expect.arrayContaining([seed.adminId, "other-admin", seed.ownerId]));
    await expect(listAccess(rep())).rejects.toBeInstanceOf(Forbidden);
    await expect(listAccess(sami())).rejects.toBeInstanceOf(Forbidden);
  });

  it("sign out everywhere ends every session of the account, audited, never across companies", async () => {
    const t1 = await createSession(db, "ahmed");
    const t2 = await createSession(db, "ahmed");
    const other = await otherAdmin();
    expect(await signOutEverywhere(other, "ahmed")).toEqual({ ok: false, error: "not_found" });
    expect(await signOutEverywhere(admin(), seed.ownerId)).toEqual({ ok: false, error: "not_found" });
    expect(await signOutEverywhere(admin(), seed.adminId)).toEqual({ ok: false, error: "self" });
    // the owner may not sign out reps (not his scope)
    expect(await signOutEverywhere(owner(), "ahmed")).toEqual({ ok: false, error: "not_found" });
    expect(await signOutEverywhere(admin(), "ahmed")).toEqual({ ok: true, signedOut: 2 });
    expect(await getSessionUser(db, t1)).toBeNull();
    expect(await getSessionUser(db, t2)).toBeNull();
    // still active: he signs in again
    const [u] = await db.select({ active: s.users.active }).from(s.users).where(eq(s.users.id, "ahmed"));
    expect(u!.active).toBe(true);
    const audit = await recentAudit(admin());
    expect(audit.map((a) => [a.action, a.targetUserId])).toEqual([["sign_out_everywhere", "ahmed"]]);
    expect(await recentAudit(other)).toEqual([]);
  });

  it("disable is reversible; the owner keeps the last owner and himself; the admin keeps the last admin", async () => {
    const t = await createSession(db, "ahmed");
    expect(await setAccountActive(admin(), "ahmed", false)).toEqual({ ok: true });
    expect(await getSessionUser(db, t)).toBeNull();
    expect(await setAccountActive(admin(), "ahmed", true)).toEqual({ ok: true });
    const again = await createSession(db, "ahmed");
    expect((await getSessionUser(db, again))?.userId).toBe("ahmed");
    expect(await setAccountActive(admin(), seed.adminId, false)).toEqual({ ok: false, error: "self" });
    const other = await otherAdmin();
    expect(await setAccountActive(other, "ahmed", false)).toEqual({ ok: false, error: "not_found" });

    expect(await setAccountActive(owner(), seed.ownerId, false)).toEqual({ ok: false, error: "self" });
    await db.insert(s.users).values({ id: "owner-2", companyId: "platform", role: "owner", name: "Second", login: "second@platform.test" });
    const owner2 = ctxOf("owner-2", "owner", "platform");
    expect(await setAccountActive(owner2, seed.ownerId, false)).toEqual({ ok: true });
    expect(await setAccountActive(owner2, seed.ownerId, true)).toEqual({ ok: true });
    await db.update(s.users).set({ active: false }).where(eq(s.users.id, seed.ownerId));
    expect(await setAccountActive(owner(), "owner-2", false)).toEqual({ ok: false, error: "last_owner" });
    // the owner turns a company admin off and on
    expect(await setAccountActive(owner(), "other-admin", false)).toEqual({ ok: true });
    expect(await setAccountActive(owner(), "other-admin", true)).toEqual({ ok: true });
    expect(await setAccountActive(owner(), "ahmed", false)).toEqual({ ok: false, error: "not_found" });
    await expect(setAccountActive(rep(), "khaled", false)).rejects.toBeInstanceOf(Forbidden);
    const actions = (await db.select({ a: s.auditLog.action, c: s.auditLog.companyId }).from(s.auditLog)).map((r) => `${r.c}:${r.a}`);
    expect(actions).toEqual(expect.arrayContaining(["demo-co:disable", "demo-co:enable", "platform:disable", "other-co:disable", "other-co:enable"]));
  });
});

describe("owner's new sign-in link for an admin", () => {
  it("owner only, admins only, voids earlier links, audited", async () => {
    await expect(issueAdminLink(admin(), seed.adminId)).rejects.toBeInstanceOf(Forbidden);
    expect(await issueAdminLink(owner(), "ahmed")).toEqual({ ok: false, error: "not_found" });
    expect(await issueAdminLink(owner(), seed.ownerId)).toEqual({ ok: false, error: "not_found" });
    const first = await issueAdminLink(owner(), seed.adminId);
    const second = await issueAdminLink(owner(), seed.adminId);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect((await acceptAdminInvite(db, first.token, "a-new-password-2026")).ok).toBe(false);
    expect((await acceptAdminInvite(db, second.token, "a-new-password-2026")).ok).toBe(true);
    expect((await db.select({ a: s.auditLog.action }).from(s.auditLog)).map((r) => r.a)).toEqual(["new_link", "new_link"]);
  });
});

describe("delete a rep's personal data on request", () => {
  /** Every figure of the company: closes and their lines, without the free-text note. */
  async function figures() {
    const closes = await db
      .select({ id: s.dailyCloses.id, userId: s.dailyCloses.userId, date: s.dailyCloses.date, status: s.dailyCloses.status, cash: s.dailyCloses.cashSales, credit: s.dailyCloses.creditSales, coll: s.dailyCloses.collections })
      .from(s.dailyCloses)
      .orderBy(s.dailyCloses.id);
    const lines = await db.select({ id: s.closeLines.id, amount: s.closeLines.amount }).from(s.closeLines).orderBy(s.closeLines.id);
    const [sum] = await db.select({ n: sql<string>`coalesce(sum(${s.closeLines.amount}), 0)::text` }).from(s.closeLines).where(eq(s.closeLines.companyId, "demo-co"));
    return { closes, lines, sum: sum!.n };
  }

  it("is admin only, own company only, reps and supervisors only, and needs the typed login", async () => {
    for (const c of [rep(), sami(), owner()]) await expect(erasePersonalData(c, "ahmed", "ahmed")).rejects.toBeInstanceOf(Forbidden);
    const other = await otherAdmin();
    expect(await erasePersonalData(other, "ahmed", "ahmed")).toEqual({ ok: false, error: "not_found" });
    expect(await erasePersonalData(admin(), "other-rep", "other-rep")).toEqual({ ok: false, error: "not_found" });
    expect(await erasePersonalData(admin(), seed.adminId, "admin@demo.test")).toEqual({ ok: false, error: "not_found" });
    expect(await erasePersonalData(admin(), "ahmed", "khaled")).toEqual({ ok: false, error: "confirm" });
    const [u] = await db.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, "ahmed"));
    expect(u!.name).not.toBe(FORMER_REP_NAME);
    expect(await db.select().from(s.auditLog)).toEqual([]);
  });

  it("removes identifiers, sign-in, push, drafts and notes; keeps every figure; audited; cannot be undone by a new link", async () => {
    await db.update(s.dailyCloses).set({ note: "my private note" }).where(eq(s.dailyCloses.userId, "ahmed"));
    const token = await createSession(db, "ahmed");
    await db.insert(s.pushSubscriptions).values({ id: "p1", companyId: "demo-co", userId: "ahmed", endpoint: "https://push.example/1", p256dh: "k", auth: "a" });
    await db.insert(s.aiDrafts).values({ id: "d".repeat(32), companyId: "demo-co", userId: "ahmed", date: "2026-11-14", source: "voice", expiresAt: new Date(Date.now() + DAY) });
    await db.insert(s.assistantMessages).values({ id: "m1", companyId: "demo-co", userId: "ahmed", role: "user", text: "question" });
    const otherBefore = await db.select().from(s.users).where(eq(s.users.companyId, "other-co"));
    const before = await figures();
    expect(before.closes.some((c) => c.userId === "ahmed")).toBe(true);

    const r = await erasePersonalData(admin(), "ahmed", " Ahmed ");
    expect(r.ok).toBe(true);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, "ahmed"));
    expect(u!.name).toBe(FORMER_REP_NAME);
    expect(u!.login).toMatch(/^former-[0-9a-f]{12}$/);
    expect([u!.pinHash, u!.passwordHash, u!.supervisorId, u!.lastSignInAt]).toEqual([null, null, null, null]);
    expect(u!.active).toBe(false);
    expect(u!.erasedAt).not.toBeNull();
    expect(await getSessionUser(db, token)).toBeNull();
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.userId, "ahmed"))).toEqual([]);
    expect(await db.select().from(s.aiDrafts).where(eq(s.aiDrafts.userId, "ahmed"))).toEqual([]);
    expect(await db.select().from(s.assistantMessages).where(eq(s.assistantMessages.userId, "ahmed"))).toEqual([]);
    expect(await db.select().from(s.invites).where(eq(s.invites.userId, "ahmed"))).toEqual([]);
    expect((await db.select({ note: s.dailyCloses.note }).from(s.dailyCloses).where(eq(s.dailyCloses.userId, "ahmed"))).every((c) => c.note === null)).toBe(true);
    expect(await figures()).toEqual(before);
    expect(await db.select().from(s.users).where(eq(s.users.companyId, "other-co"))).toEqual(otherBefore);
    const audit = await db.select().from(s.auditLog);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ companyId: "demo-co", action: "erase_personal_data", targetUserId: "ahmed", actorId: seed.adminId });
    expect(JSON.stringify(audit[0]!.detail)).not.toMatch(/ahmed|private|question/);

    // never brought back: no new link, no switch on, not erasable twice, not listed as erasable
    expect(await issueInvite(admin(), "ahmed")).toEqual({ ok: false, error: "not_found" });
    expect(await setActive(admin(), "ahmed", true)).toEqual({ ok: false, error: "not_found" });
    expect(await setAccountActive(admin(), "ahmed", true)).toEqual({ ok: false, error: "erased" });
    expect(await erasePersonalData(admin(), "ahmed", u!.login)).toEqual({ ok: false, error: "not_found" });
    expect((await erasableUsers(admin())).map((x) => x.id)).not.toContain("ahmed");
  });

  it("a supervisor's reps keep working with no supervisor", async () => {
    expect((await erasePersonalData(admin(), "sami", "sami")).ok).toBe(true);
    const reps = await db.select({ id: s.users.id, active: s.users.active }).from(s.users).where(and(eq(s.users.companyId, "demo-co"), eq(s.users.supervisorId, "sami")));
    expect(reps).toEqual([]);
    const [k] = await db.select({ active: s.users.active }).from(s.users).where(eq(s.users.id, "khaled"));
    expect(k!.active).toBe(true);
  });
});

describe("health page data", () => {
  it("is the owner's only", async () => {
    await expect(getHealth(admin())).rejects.toBeInstanceOf(Forbidden);
    await expect(getHealth(rep())).rejects.toBeInstanceOf(Forbidden);
  });

  it("groups errors and AI outcomes, reads the migrations and the last job, and shows settings as set / not set only", async () => {
    const now = new Date();
    await recordError(db, { source: "action", route: "/app/close", error: new Error("x"), companyId: "demo-co" }, now);
    await recordError(db, { source: "action", route: "/app/close", error: new Error("x"), companyId: "demo-co" }, now);
    await recordError(db, { source: "job", route: "/old", error: new Error("y") }, new Date(now.getTime() - 3 * DAY));
    await db.insert(s.aiUsage).values([
      { id: "u1", companyId: "demo-co", userId: "ahmed", kind: "vision", feature: "close_photo", outcome: "ok", attempts: 2, fallback: true, latencyMs: 1 },
      { id: "u2", companyId: "demo-co", userId: "ahmed", kind: "vision", feature: "close_photo", outcome: "rate_limited", attempts: 2, fallback: false, latencyMs: 1 },
    ]);
    await recordCronRun(db, now, true, { run: "morning" });
    const env = { GEMINI_API_KEY: "AIza-very-secret", CRON_SECRET: "cron-secret-value-123", SETUP_TOKEN: "setup-secret-value" };
    const h = await getHealth(owner(), { env, now });
    expect(h.errors.day.map((g) => [g.route, g.count, g.companyName !== null])).toEqual([["/app/close", 2, true]]);
    expect(h.errors.week).toHaveLength(2);
    expect(h.ai.day).toMatchObject({ total: 2, ok: 1, fallback: 1, rateLimited: 1 });
    expect(h.database.ok).toBe(true);
    expect(h.database.migrationsApplied).toBe(h.database.migrationsExpected);
    expect(h.database.latestMigration).toBe("0028_ops_safety");
    expect(h.cron.lastAt?.toISOString()).toBe(now.toISOString());
    expect(h.cron.ok).toBe(true);
    expect(h.keys.find((k) => k.name === "AI: Gemini")).toMatchObject({ set: true, good: true });
    expect(h.keys.find((k) => k.name.startsWith("SETUP_TOKEN"))).toMatchObject({ set: true, good: false });
    expect(h.alert).toBe(false);
    expect(JSON.stringify(h)).not.toMatch(/very-secret|cron-secret|setup-secret/);
  });
});
