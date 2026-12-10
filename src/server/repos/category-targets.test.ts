import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Component } from "@/domain/commission";
import type { Ctx } from "@/server/ctx";
import { applyTargets, getTargetGrid, listTargetChanges } from "@/server/admin/targets";
import { getSchemeEditor, publishScheme, saveDraft } from "@/server/admin/schemes";
import { getOverview } from "@/server/admin/overview";
import { processUpload } from "@/server/admin/uploads";
import { Forbidden } from "@/server/auth/roles";
import { getCommissionView } from "./commission";
import { loadTargets } from "./month-data";
import { getMonthView } from "./month-view";
import { getStatement } from "./statement";
import { getTeamBoard } from "./team-board";

// Plan 4 B2: a rep's category target set apart from the sum of its sizes, read by every consumer.

let db: Db;
let seed: SeedResult;
const NOV = { year: 2026, month: 11 };
const AT = { ...NOV, today: "2026-11-14" };

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const ctxOf = (userId: string, role: Ctx["role"], companyId = seed.companyId): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const admin = () => ctxOf(seed.adminId, "admin");
const ahmed = () => ctxOf(seed.repId, "rep");
const sami = () => ctxOf(seed.supervisorId, "supervisor");

/** bev and a second size bev2 make the beverage category (Ahmed: bev target 3000, bev2 1000 with 60 sold on 1 Nov). */
async function addBeverageCategory() {
  await db.update(s.targetLines).set({ groupCode: "beverage" }).where(eq(s.targetLines.id, "bev"));
  await db.insert(s.targetLines).values({ id: "bev2", companyId: seed.companyId, code: "bev2", nameAr: "مشروبات 2", nameEn: "Beverages 2", nameUr: "مشروبات 2", unit: "cases", kind: "sales", sort: 9, groupCode: "beverage" });
  await db.insert(s.targets).values({ id: "t-bev2", companyId: seed.companyId, userId: seed.repId, lineId: "bev2", year: 2026, month: 11, amount: 1000 });
  const [close] = await db.select({ id: s.dailyCloses.id }).from(s.dailyCloses).where(and(eq(s.dailyCloses.userId, seed.repId), eq(s.dailyCloses.date, "2026-11-01")));
  await db.insert(s.closeLines).values({ id: "cl-bev2", companyId: seed.companyId, closeId: close!.id, lineId: "bev2", amount: 60 });
}

const catTiers: Component = {
  id: "c_cat",
  type: "tiered",
  label: "شرائح فئة المشروبات",
  lineId: "group:beverage",
  tiers: [
    { minPct: 30, pay: { kind: "fixed", amount: 1_000 } },
    { minPct: 50, pay: { kind: "fixed", amount: 5_000 } },
  ],
};

async function publishWith(extra: Component[]) {
  const e = await getSchemeEditor(admin(), NOV);
  if (!e.ok) throw new Error("period");
  const components = [...(e.draft ?? e.published ?? []), ...extra];
  const saved = await saveDraft(admin(), { ...NOV, components, expectedVersion: e.version, expectedDraftRev: e.draftRev });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  const pub = await publishScheme(admin(), { ...NOV, expectedVersion: e.version, expectedDraftRev: saved.draftRev });
  if (!pub.ok) throw new Error(JSON.stringify(pub));
}

const setCat = (amount: number | null, userId = seed.repId, year = 2026, month = 11) =>
  applyTargets(admin(), { year, month, source: "form", entries: [{ userId, lineId: "group:beverage", amount }] });

describe("old data: no category target, same numbers as before", () => {
  it("month view, commission, statement and board: the category target is the sum of its sizes", async () => {
    await addBeverageCategory();
    await publishWith([catTiers]);
    const view = await getMonthView(ahmed(), AT);
    const bev = view.groups.find((g) => g.groupCode === "beverage")!;
    expect(bev).toMatchObject({ target: 4000, targetSum: 4000, targetSet: false });
    expect(view.groupTargets).toEqual({});
    const comm = await getCommissionView(ahmed(), AT);
    const row = comm.actual.results.find((r) => r.componentId === "c_cat")!;
    expect(row.detail.pct).toBe(Math.floor((bev.achieved * 100) / 4000));
    const st = await getStatement(ahmed(), AT);
    expect(st.sections.find((x) => x.groupCode === "beverage")!.subtotal).toMatchObject({ target: 4000, targetSet: false });
    const board = await getTeamBoard(sami(), { today: AT.today });
    expect(board.reps.find((r) => r.repId === seed.repId)!.entries.find((e) => e.key === "group:beverage")).toMatchObject({ target: 4000 });
  });
});

describe("a category target set on the targets page", () => {
  it("every consumer reads it: pace, commission, projection, statement, board, overview input", async () => {
    await addBeverageCategory();
    await publishWith([catTiers]);
    const before = await getCommissionView(ahmed(), AT);
    expect(await setCat(1000)).toEqual({ ok: true, changed: 1 });
    const view = await getMonthView(ahmed(), AT);
    const bev = view.groups.find((g) => g.groupCode === "beverage")!;
    expect(bev).toMatchObject({ target: 1000, targetSum: 4000, targetSet: true });
    expect(bev.pace.pct).toBe(Math.floor((bev.achieved * 100) / 1000));
    // Line targets are untouched.
    expect(view.lines.find((l) => l.lineId === "bev")!.target).toBe(3000);
    const after = await getCommissionView(ahmed(), AT);
    const row = after.actual.results.find((r) => r.componentId === "c_cat")!;
    expect(row.detail.pct).toBe(bev.pace.pct);
    expect(after.actual.total).toBeGreaterThanOrEqual(before.actual.total);
    expect(after.projected.results.find((r) => r.componentId === "c_cat")!.detail.pct).toBeGreaterThanOrEqual(row.detail.pct!);
    const st = await getStatement(ahmed(), AT);
    expect(st.sections.find((x) => x.groupCode === "beverage")!.subtotal).toMatchObject({ target: 1000, targetSum: 4000, targetSet: true });
    const board = await getTeamBoard(sami(), { today: AT.today });
    expect(board.reps.find((r) => r.repId === seed.repId)!.entries.find((e) => e.key === "group:beverage")).toMatchObject({ target: 1000 });
    // The admin overview reads the same figures (its per-category rows use the month view's groups).
    const ov = await getOverview(admin(), AT);
    expect(ov.reps.find((r) => r.repId === seed.repId)).toBeDefined();
  });

  it("a category target of 0 is a real zero", async () => {
    await addBeverageCategory();
    await publishWith([catTiers]);
    await setCat(0);
    const view = await getMonthView(ahmed(), AT);
    expect(view.groups.find((g) => g.groupCode === "beverage")).toMatchObject({ target: 0, targetSet: true });
    const comm = await getCommissionView(ahmed(), AT);
    expect(comm.actual.results.find((r) => r.componentId === "c_cat")!.reason).toBe("no_target");
  });

  it("removing it (empty cell) brings back the sum, and both changes are logged as a category", async () => {
    await addBeverageCategory();
    await setCat(1000);
    expect(await setCat(null)).toEqual({ ok: true, changed: 1 });
    expect((await getMonthView(ahmed(), AT)).groups.find((g) => g.groupCode === "beverage")).toMatchObject({ target: 4000, targetSet: false });
    const log = await listTargetChanges(admin(), { limit: 5 });
    expect(log.slice(0, 2).map((c) => [c.category, c.oldAmount, c.newAmount])).toEqual([
      [true, 1000, null],
      [true, null, 1000],
    ]);
    expect(log[0]!.lineName).toBe("مشروبات");
  });

  it("the grid shows it under group:<code>, with the category listed", async () => {
    await addBeverageCategory();
    await setCat(1500);
    const grid = await getTargetGrid(admin(), NOV);
    expect(grid.groups.map((g) => g.code)).toContain("beverage");
    expect(grid.amounts[`${seed.repId}|group:beverage`]).toBe(1500);
  });

  it("refuses an unknown or mixed-unit category, a negative amount, another company's rep, and a non-admin", async () => {
    await addBeverageCategory();
    expect(await applyTargets(admin(), { ...NOV, source: "form", entries: [{ userId: seed.repId, lineId: "group:nope", amount: 1 }] })).toEqual({ ok: false, errors: { [`${seed.repId}|group:nope`]: "not_found" } });
    expect(await setCat(-1)).toEqual({ ok: false, errors: { [`${seed.repId}|group:beverage`]: "invalid" } });
    expect(await setCat(5, seed.otherRepId)).toEqual({ ok: false, errors: { [`${seed.otherRepId}|group:beverage`]: "not_found" } });
    // food (value) joins beverage (cases): the category mixes units and takes no target of its own.
    await db.update(s.targetLines).set({ groupCode: "beverage" }).where(eq(s.targetLines.id, "food"));
    expect(await setCat(5)).toEqual({ ok: false, errors: { [`${seed.repId}|group:beverage`]: "not_found" } });
    await expect(applyTargets(ahmed(), { ...NOV, source: "form", entries: [{ userId: seed.repId, lineId: "group:beverage", amount: 1 }] })).rejects.toBeInstanceOf(Forbidden);
    expect(await db.select().from(s.categoryTargets)).toEqual([]);
  });

  it("all or nothing with line targets: a bad category entry writes no line target either", async () => {
    await addBeverageCategory();
    const r = await applyTargets(admin(), { ...NOV, source: "form", entries: [{ userId: seed.repId, lineId: "bev", amount: 1 }, { userId: seed.repId, lineId: "group:nope", amount: 1 }] });
    expect(r.ok).toBe(false);
    expect((await getMonthView(ahmed(), AT)).lines.find((l) => l.lineId === "bev")!.target).toBe(3000);
  });

  it("another company never reads it", async () => {
    await addBeverageCategory();
    await setCat(1000);
    const other = await loadTargets(ctxOf(seed.otherRepId, "rep", "other-co"), 2026, 11);
    expect(other.groupTargets.size).toBe(0);
  });
});

describe("carry-forward", () => {
  it("December without rows carries November's category target; entering a December line target ends it", async () => {
    await addBeverageCategory();
    await setCat(1500);
    const dec = { year: 2026, month: 12, today: "2026-12-01" };
    expect((await getMonthView(ahmed(), dec)).groups.find((g) => g.groupCode === "beverage")).toMatchObject({ target: 1500, targetSet: true });
    await applyTargets(admin(), { year: 2026, month: 12, source: "form", entries: [{ userId: seed.repId, lineId: "bev", amount: 3100 }] });
    expect((await getMonthView(ahmed(), dec)).groups.find((g) => g.groupCode === "beverage")).toMatchObject({ target: 3100, targetSet: false });
    // November keeps its own.
    expect((await getMonthView(ahmed(), AT)).groups.find((g) => g.groupCode === "beverage")).toMatchObject({ target: 1500 });
  });
});

describe("Excel targets upload with a category row", () => {
  async function file(rows: (string | number)[][]): Promise<ArrayBuffer> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("targets");
    ws.addRow(["login", "year", "month", "line", "amount"]);
    for (const r of rows) ws.addRow(r);
    const buf = await wb.xlsx.writeBuffer();
    return buf as ArrayBuffer;
  }
  it("applies a group:<code> row as the category target", async () => {
    await addBeverageCategory();
    const res = await processUpload(admin(), { kind: "targets", filename: "t.xlsx", data: await file([["ahmed", 2026, 11, "group:beverage", 2222]]) }, { today: AT.today });
    expect(res).toMatchObject({ applied: true, rows: 1, errors: [] });
    expect((await getMonthView(ahmed(), AT)).groups.find((g) => g.groupCode === "beverage")).toMatchObject({ target: 2222, targetSet: true });
  });
  it("a daily file never takes a category", async () => {
    await addBeverageCategory();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("daily");
    ws.addRow(["login", "date", "line", "amount"]);
    ws.addRow(["ahmed", "2026-11-12", "group:beverage", 5]);
    const res = await processUpload(admin(), { kind: "daily", filename: "d.xlsx", data: (await wb.xlsx.writeBuffer()) as ArrayBuffer }, { today: AT.today });
    expect(res.applied).toBe(false);
    expect(res.errors).toEqual([{ row: 2, column: "line", code: "unknown_line" }]);
  });
});

describe("admin overview (plan 4 D2)", () => {
  it("category rows: summed over reps with a target, each paced as on his home screen", async () => {
    await addBeverageCategory();
    await setCat(1000);
    const ov = await getOverview(admin(), AT);
    const row = ov.categories.find((c) => c.groupCode === "beverage")!;
    const views = await Promise.all(ov.reps.map((r) => getMonthView(ctxOf(r.repId, "rep"), AT)));
    const groups = views.flatMap((v) => v.groups.filter((g) => g.groupCode === "beverage" && g.target > 0));
    expect(row.reps).toBe(groups.length);
    expect(row.target).toBe(groups.reduce((a, g) => a + g.target, 0));
    expect(row.achieved).toBe(groups.reduce((a, g) => a + g.achieved, 0));
    expect(row.expected).toBe(groups.reduce((a, g) => a + g.pace.expected, 0));
    expect(row.unit).toBe("cases");
    // Ahmed's own category target (1000) is in the sum, not his sizes' 4000.
    expect(groups.find((g) => g.targetSet)?.target).toBe(1000);
  });

  it("a close made today counts today as a day gone in the category's expected figure", async () => {
    await addBeverageCategory();
    const before = (await getOverview(admin(), AT)).categories.find((c) => c.groupCode === "beverage")!;
    await db.insert(s.dailyCloses).values({ id: "today-close", companyId: seed.companyId, userId: seed.repId, date: AT.today, status: "confirmed" });
    const after = (await getOverview(admin(), AT)).categories.find((c) => c.groupCode === "beverage")!;
    expect(after.expected).toBeGreaterThan(before.expected);
  });

  it("counts the open unmatched report names of the company only", async () => {
    await db.insert(s.aiUnmatchedItems).values([
      { id: "u1", companyId: seed.companyId, nameKey: "a", name: "A" },
      { id: "u2", companyId: seed.companyId, nameKey: "b", name: "B" },
      { id: "u3", companyId: seed.companyId, nameKey: "c", name: "C", status: "ignored" },
      { id: "u4", companyId: "other-co", nameKey: "a", name: "A" },
    ]);
    expect((await getOverview(admin(), AT)).unmatchedOpen).toBe(2);
  });
});
