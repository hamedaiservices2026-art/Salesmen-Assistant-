import { beforeAll, describe, expect, it } from "vitest";
import { eq, ne, sql } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { DEMO_COMPANY_ID, DEMO_LINES, DEMO_REPS } from "@/domain/demo/pepsi";
import type { Ctx } from "@/server/ctx";
import { Forbidden } from "@/server/auth/roles";
import { peekAdminInvite, peekInvite } from "@/server/auth/invites";
import { loadRowPatterns } from "@/server/ai/field-map";
import { getCommissionView } from "@/server/repos/commission";
import { createDemoCompany, type DemoResult } from "./demo-company";

let db: Db;
let seed: SeedResult;
let first: DemoResult;
const TODAY = "2026-12-02";
const tables = [s.users, s.targetLines, s.targets, s.dailyCloses, s.closeLines, s.schemes, s.schemeVersions, s.aiFieldMaps, s.invites] as const;

/** Every row of every other company, as one comparable snapshot. */
async function others(): Promise<string> {
  const out: unknown[] = [];
  out.push(await db.select().from(s.companies).where(ne(s.companies.id, DEMO_COMPANY_ID)).orderBy(s.companies.id));
  for (const t of tables) {
    const rows = await db.select().from(t as never);
    out.push((rows as { companyId?: string; userId?: string }[]).filter((r) => r.companyId !== undefined && r.companyId !== DEMO_COMPANY_ID).map((r) => JSON.stringify(r)).sort());
  }
  return JSON.stringify(out);
}

const ownerCtx = (): Ctx => ({ db, companyId: "platform", userId: seed.ownerId, role: "owner", locale: "ar", timeZone: "Asia/Riyadh" });

let before: string;
beforeAll(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
  before = await others();
  first = await createDemoCompany(ownerCtx(), { today: TODAY, now: new Date("2026-12-02T15:00:00Z") });
}, 120_000);

describe("createDemoCompany", () => {
  it("is for the platform owner only", async () => {
    const admin: Ctx = { db, companyId: seed.companyId, userId: seed.adminId, role: "admin", locale: "ar", timeZone: "Asia/Riyadh" };
    await expect(createDemoCompany(admin, { today: TODAY })).rejects.toBeInstanceOf(Forbidden);
  });

  it("creates the company clearly named, with one invite link each for the admin, the supervisor and four reps", async () => {
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.created).toBe(true);
    const [c] = await db.select().from(s.companies).where(eq(s.companies.id, DEMO_COMPANY_ID));
    expect(c?.name).toBe("Demo – Pepsi");
    expect(c?.aiEnabled).toBe(true);
    expect(first.links.map((l) => l.role)).toEqual(["admin", "supervisor", "rep", "rep", "rep", "rep"]);
    const admin = first.links[0]!;
    expect(admin.path.startsWith("/admin/invite/")).toBe(true);
    expect(await peekAdminInvite(db, admin.path.split("/").pop()!)).toBeTruthy();
    expect(await peekInvite(db, first.links[2]!.path.split("/").pop()!)).toBeTruthy();
  });

  it("creates the 19 package lines, their patterns, December targets and a published scheme", async () => {
    const lines = await db.select().from(s.targetLines).where(eq(s.targetLines.companyId, DEMO_COMPANY_ID));
    expect(lines.map((l) => l.code).sort()).toEqual(DEMO_LINES.map((l) => l.code).sort());
    expect(new Set(lines.map((l) => l.groupCode))).toEqual(new Set(["csd", "lrb", "water"]));
    const users = await db.select().from(s.users).where(eq(s.users.companyId, DEMO_COMPANY_ID));
    const rep1 = users.find((u) => u.login === DEMO_REPS[0]!.login)!;
    const patterns = await loadRowPatterns({ db, companyId: DEMO_COMPANY_ID, userId: rep1.id, role: "rep", locale: "ar", timeZone: "Asia/Riyadh" });
    expect(patterns).toContainEqual({ lineCode: "csd_nrb250", pattern: "CSD_NRB250" });
    const targets = await db.select().from(s.targets).where(eq(s.targets.companyId, DEMO_COMPANY_ID));
    expect(targets).toHaveLength(4 * 19);
    expect(targets.every((t) => t.year === 2026 && t.month === 12 && t.amount > 0)).toBe(true);
    const [scheme] = await db.select().from(s.schemes).where(eq(s.schemes.companyId, DEMO_COMPANY_ID));
    expect(scheme?.published).toBe(true);
    expect((scheme?.components as { type: string }[]).map((c) => c.type)).toEqual(["tiered", "tiered", "tiered", "per_unit", "per_unit"]);
  });

  it("adds sample closes up to 2 December through saveClose, with collections by type", async () => {
    if (!first.ok) return;
    expect(first.closes.total).toBeGreaterThanOrEqual(4 * 9);
    expect(first.closes.added).toBe(first.closes.total);
    const closes = await db.select().from(s.dailyCloses).where(eq(s.dailyCloses.companyId, DEMO_COMPANY_ID));
    expect(closes.every((c) => c.status === "confirmed" && c.date <= TODAY && c.date >= "2026-11-21")).toBe(true);
    expect(closes.every((c) => c.collections === c.collectedCash + c.collectedPos + c.collectedTransfer && c.collectedPos > 0)).toBe(true);
  });

  it("gives the four reps different standings: the best projects the double tier, the weakest none", async () => {
    const users = await db.select().from(s.users).where(eq(s.users.companyId, DEMO_COMPANY_ID));
    const tiers: number[] = [];
    for (const r of DEMO_REPS) {
      const u = users.find((x) => x.login === r.login)!;
      const view = await getCommissionView({ db, companyId: DEMO_COMPANY_ID, userId: u.id, role: "rep", locale: "ar", timeZone: "Asia/Riyadh" }, { year: 2026, month: 12, today: TODAY });
      const csd = view.projected.results.find((x) => x.componentId === "c_csd")!;
      tiers.push(csd.amount);
    }
    // CSD pays 1,200 SAR at 100 % and 2,400 at 110 % (EXAMPLE numbers), in halalas.
    expect(tiers[0]).toBe(240_000);
    expect(tiers[3]).toBe(0);
    expect(new Set(tiers).size).toBeGreaterThan(1);
  });

  it("changes nothing in any other company", async () => {
    expect(await others()).toBe(before);
    const foreign = await db.execute(sql`select count(*)::int as n from close_lines cl join daily_closes dc on dc.id = cl.close_id where dc.company_id = ${DEMO_COMPANY_ID} and cl.company_id <> ${DEMO_COMPANY_ID}`);
    expect(((foreign as unknown as { rows: { n: number }[] }).rows ?? [])[0]?.n ?? 0).toBe(0);
  });

  it("is idempotent: a second press adds nothing and shows no links again", async () => {
    const count = async () => (await db.select().from(s.dailyCloses).where(eq(s.dailyCloses.companyId, DEMO_COMPANY_ID))).length;
    const n = await count();
    const again = await createDemoCompany(ownerCtx(), { today: TODAY });
    expect(again).toMatchObject({ ok: true, created: false, links: [], closes: { added: 0 } });
    expect(await count()).toBe(n);
    expect((await db.select().from(s.companies).where(eq(s.companies.id, DEMO_COMPANY_ID))).length).toBe(1);
    expect(await others()).toBe(before);
  });

  it("stops adding sample days at its deadline and completes them on the next press", async () => {
    const db2 = await createTestDb();
    const seed2 = await seedDemo(db2);
    const owner: Ctx = { db: db2, companyId: "platform", userId: seed2.ownerId, role: "owner", locale: "ar", timeZone: "Asia/Riyadh" };
    const cut = await createDemoCompany(owner, { today: TODAY, deadlineAt: 0 });
    expect(cut).toMatchObject({ ok: true, created: true, closes: { added: 0, done: 0 } });
    const rest = await createDemoCompany(owner, { today: TODAY });
    expect(rest.ok && rest.closes.done === rest.closes.total && rest.closes.added === rest.closes.total).toBe(true);
  }, 120_000);
});
