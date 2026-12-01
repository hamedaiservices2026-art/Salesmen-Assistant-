import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { sampleScheme } from "@/domain/commission/sample-fixture";
import type { Component } from "@/domain/commission";
import type { Ctx } from "@/server/ctx";
import { getSchemeEditor, publishScheme, saveDraft } from "@/server/admin/schemes";
import { listAllLines, saveLine, setLineActive } from "@/server/admin/lines";
import { getCommissionView } from "./commission";
import { getHistoryMonths } from "./history";
import { getStatement } from "./statement";

// Plan 4 B1: commission by category (`group:<code>` = the sum of the category's lines).

let db: Db;
let seed: SeedResult;
const NOV = { year: 2026, month: 11 };
const AT = { ...NOV, today: "2026-11-14" };

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const ctxOf = (userId: string, role: Ctx["role"]): Ctx => ({ db, companyId: seed.companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const admin = () => ctxOf(seed.adminId, "admin");
const ahmed = () => ctxOf(seed.repId, "rep");

/** bev joins the beverage category with a second size, bev2 (Ahmed: target 1000, 60 sold on 1 Nov). */
async function addBeverageCategory() {
  await db.update(s.targetLines).set({ groupCode: "beverage" }).where(eq(s.targetLines.id, "bev"));
  await db.update(s.targetLines).set({ groupCode: "food" }).where(eq(s.targetLines.id, "food"));
  await db.insert(s.targetLines).values({ id: "bev2", companyId: seed.companyId, code: "bev2", nameAr: "مشروبات 2", nameEn: "Beverages 2", nameUr: "مشروبات 2", unit: "cases", kind: "sales", sort: 9, groupCode: "beverage" });
  await db.insert(s.targets).values({ id: "t-bev2", companyId: seed.companyId, userId: seed.repId, lineId: "bev2", year: 2026, month: 11, amount: 1000 });
  const [close] = await db
    .select({ id: s.dailyCloses.id })
    .from(s.dailyCloses)
    .where(and(eq(s.dailyCloses.userId, seed.repId), eq(s.dailyCloses.date, "2026-11-01")));
  await db.insert(s.closeLines).values({ id: "cl-bev2", companyId: seed.companyId, closeId: close!.id, lineId: "bev2", amount: 60 });
}

async function publish(components: Component[]) {
  const e = await getSchemeEditor(admin(), NOV);
  if (!e.ok) throw new Error("period");
  const saved = await saveDraft(admin(), { ...NOV, components, expectedVersion: e.version, expectedDraftRev: e.draftRev });
  if (!saved.ok) return saved;
  return publishScheme(admin(), { ...NOV, expectedVersion: e.version, expectedDraftRev: saved.draftRev });
}

const bevCategory: Component = {
  id: "c_cat",
  type: "tiered",
  label: "شرائح فئة المشروبات",
  labelEn: "Beverage category tiers",
  lineId: "group:beverage",
  tiers: [
    { minPct: 30, pay: { kind: "fixed", amount: 1_000 } },
    { minPct: 50, pay: { kind: "fixed", amount: 5_000 } },
  ],
};

describe("golden: November results do not change", () => {
  it("Ahmed's November commission is 41,400 so far, 347,855 projected, 640,000 at full target, with or without categories on the lines", async () => {
    const before = await getCommissionView(ahmed(), AT);
    expect([before.actual.total, before.projected.total, before.atFullTarget.total]).toEqual([41_400, 347_855, 640_000]);
    expect(before.nearest).toMatchObject({ componentId: "c_bev", gap: 5, gain: 100_000 });
    await db.update(s.targetLines).set({ groupCode: "beverage" }).where(eq(s.targetLines.id, "bev"));
    await db.update(s.targetLines).set({ groupCode: "food" }).where(eq(s.targetLines.id, "food"));
    const after = await getCommissionView(ahmed(), AT);
    expect(after.actual).toEqual(before.actual);
    expect(after.projected).toEqual(before.projected);
    expect(after.atFullTarget).toEqual(before.atFullTarget);
    expect(after.nearest).toEqual(before.nearest);
    const st = await getStatement(ahmed(), AT);
    expect(st.commission?.total).toBe(41_400);
  });

  it("every rep's November history total is unchanged by categories on the lines", async () => {
    const totals = async () =>
      Promise.all(["ahmed", "khaled", "omar", "yousef"].map(async (id) => (await getHistoryMonths(ctxOf(id, "rep"), { today: "2026-12-01" })).map((m) => [m.year, m.month, m.commission])));
    const before = await totals();
    await db.update(s.targetLines).set({ groupCode: "beverage" }).where(eq(s.targetLines.id, "bev"));
    expect(await totals()).toEqual(before);
  });
});

describe("a scheme component on a category", () => {
  it("the editor's refs list the categories; a published category tier pays on the sum of its lines", async () => {
    await addBeverageCategory();
    const e = await getSchemeEditor(admin(), NOV);
    expect(e.ok && e.refs.groups).toEqual([
      { code: "beverage", unit: "cases", lineIds: ["bev", "bev2"] },
      { code: "food", unit: "value", lineIds: ["food"] },
    ]);
    expect(await publish([...sampleScheme.components, bevCategory])).toMatchObject({ ok: true });
    const view = await getCommissionView(ahmed(), AT);
    // bev 1140 + bev2 60 = 1200 of 3000 + 1000 = 4000: 30%.
    const cat = view.actual.results.find((r) => r.componentId === "c_cat")!;
    expect(cat).toMatchObject({ amount: 1_000, reason: "tier", detail: { lineId: "group:beverage", pct: 30, achieved: 1200 } });
    // The line components pay what they paid before.
    expect(view.actual.total).toBe(41_400 + 1_000);
    // The statement's breakdown carries the same result.
    const st = await getStatement(ahmed(), AT);
    expect(st.commission?.results.find((r) => r.componentId === "c_cat")?.amount).toBe(1_000);
  });

  it("an unknown or mixed-unit category is refused", async () => {
    await addBeverageCategory();
    expect(await publish([{ ...bevCategory, lineId: "group:snacks" }])).toEqual({ ok: false, issues: [{ path: "components.0.lineId", code: "unknown_line" }] });
    // A value line in the beverage category makes it mixed (no single unit): not a category a scheme can name.
    await db.update(s.targetLines).set({ groupCode: "beverage" }).where(eq(s.targetLines.id, "food"));
    expect(await publish([bevCategory])).toEqual({ ok: false, issues: [{ path: "components.0.lineId", code: "unknown_line" }] });
  });

  it("R23b: a line a published scheme names through its category cannot be turned off; one of another category can", async () => {
    await addBeverageCategory();
    await db.insert(s.targetLines).values({ id: "snack", companyId: seed.companyId, code: "snack", nameAr: "سناكس", nameEn: "Snacks", nameUr: "سنیکس", unit: "cases", kind: "sales", sort: 10, groupCode: "snacks" });
    expect(await publish([...sampleScheme.components, bevCategory])).toMatchObject({ ok: true });
    expect(await setLineActive(admin(), "bev2", false, { today: "2026-11-14" })).toEqual({ ok: false, error: "in_scheme" });
    expect(await setLineActive(admin(), "snack", false, { today: "2026-11-14" })).toEqual({ ok: true });
    // Moving a size out of the named category (or making it a total line) would change pay too.
    const [bev2] = await db.select().from(s.targetLines).where(eq(s.targetLines.id, "bev2"));
    const base = { id: "bev2", code: "bev2", nameAr: bev2!.nameAr, nameEn: bev2!.nameEn, nameUr: bev2!.nameUr, unit: "cases" as const, kind: "sales" as const };
    expect(await saveLine(admin(), { ...base, groupCode: null }, { today: "2026-11-14" })).toEqual({ ok: false, errors: { groupCode: "in_scheme" } });
    expect(await saveLine(admin(), { ...base, sumOfGroup: "beverage" }, { today: "2026-11-14" })).toEqual({ ok: false, errors: { sumOfGroup: "in_scheme" } });
    // Moving an active snack line INTO the named category is refused as well.
    expect(await setLineActive(admin(), "snack", true, { today: "2026-11-14" })).toEqual({ ok: true });
    const snackBase = { id: "snack", code: "snack", nameAr: "سناكس", nameEn: "Snacks", nameUr: "سنیکس", unit: "cases" as const, kind: "sales" as const };
    expect(await saveLine(admin(), { ...snackBase, groupCode: "beverage" }, { today: "2026-11-14" })).toEqual({ ok: false, errors: { groupCode: "in_scheme" } });
    // A new line can join the named category in its unit (it adds its own target and sales), not in another unit (the category would stop adding up).
    const fresh = { code: "bev3", nameAr: "مشروبات 3", nameEn: "Beverages 3", nameUr: "مشروبات 3", kind: "sales" as const, groupCode: "beverage" };
    expect(await saveLine(admin(), { ...fresh, code: "bevv", unit: "value" }, { today: "2026-11-14" })).toEqual({ ok: false, errors: { groupCode: "in_scheme" } });
    expect(await saveLine(admin(), { ...fresh, unit: "cases" }, { today: "2026-11-14" })).toMatchObject({ ok: true });
    // Names can still change.
    expect(await saveLine(admin(), { ...base, nameEn: "Bev two" }, { today: "2026-11-14" })).toEqual({ ok: true, id: "bev2" });
    // The category's lines count as in use (their code, unit and kind are fixed).
    const rows = await listAllLines(admin());
    expect(rows.find((r) => r.lineId === "bev2")?.inUse).toBe(true);
  });

  it("past months keep the scheme in force then: a December category scheme does not change November", async () => {
    await addBeverageCategory();
    const nov = (await getCommissionView(ahmed(), AT)).actual.total;
    const e = await getSchemeEditor(admin(), { year: 2026, month: 12 });
    if (!e.ok) throw new Error("period");
    const saved = await saveDraft(admin(), { year: 2026, month: 12, components: [bevCategory], expectedVersion: e.version, expectedDraftRev: e.draftRev });
    expect(saved).toMatchObject({ ok: true });
    expect(await publishScheme(admin(), { year: 2026, month: 12, expectedVersion: e.version, expectedDraftRev: (saved as { draftRev: number }).draftRev })).toMatchObject({ ok: true });
    expect((await getCommissionView(ahmed(), AT)).actual.total).toBe(nov);
    // December: the category carries November's targets (4000) and has nothing sold yet.
    const dec = await getCommissionView(ahmed(), { year: 2026, month: 12, today: "2026-12-01" });
    expect(dec.actual.results).toEqual([expect.objectContaining({ componentId: "c_cat", reason: "below_first_tier", detail: expect.objectContaining({ lineId: "group:beverage", achieved: 0 }) })]);
  });
});
