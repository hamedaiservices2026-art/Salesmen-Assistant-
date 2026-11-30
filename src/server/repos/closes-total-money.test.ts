import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { getClose, saveClose, type CloseForm } from "./closes";
import { getHistoryDays } from "./history";

const TODAY = "2026-11-14";
let db: Db;
let seed: SeedResult;

function ahmed(): Ctx {
  return { db, companyId: seed.companyId, userId: seed.repId, role: "rep", locale: "ar", timeZone: "Asia/Riyadh" };
}

function form(lines: Record<string, number>, extra: Partial<CloseForm> = {}): CloseForm {
  return { date: TODAY, lines, focus: {}, cashSales: 0, creditSales: 0, collections: 0, expenses: 0, loaded: 0, sold: 0, returned: 0, returns: [], note: "", ...extra };
}

async function stored(): Promise<Record<string, { amount: number; source: string }>> {
  const [close] = await db.select().from(s.dailyCloses).where(and(eq(s.dailyCloses.userId, seed.repId), eq(s.dailyCloses.date, TODAY)));
  const rows = await db.select().from(s.closeLines).where(eq(s.closeLines.closeId, close!.id));
  return Object.fromEntries(rows.map((r) => [r.lineId, { amount: r.amount, source: r.source }]));
}

const base = { bev: 100, food: 1000, coll: 500 };

async function addSizes(): Promise<void> {
  const line = (id: string, extra: Partial<typeof s.targetLines.$inferInsert>) => ({
    id,
    companyId: seed.companyId,
    code: id,
    nameAr: id,
    nameEn: id,
    nameUr: id,
    unit: "cases" as const,
    kind: "sales" as const,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    ...extra,
  });
  await db.insert(s.targetLines).values([
    line("kinza", { sumOfGroup: "beverage", sort: 10 }),
    line("can250", { groupCode: "beverage", sizeMl: 250, packsPerCase: 5, sort: 11 }),
    line("can320", { groupCode: "beverage", sizeMl: 320, sort: 12 }),
  ]);
}

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

describe("the Kinza total is the sum of the beverage sizes", () => {
  beforeEach(addSizes);

  it("stores 74 + 31 = 105, whatever was posted for the total", async () => {
    expect(await saveClose(ahmed(), form({ ...base, can250: 74, can320: 31, kinza: 999 }), { today: TODAY })).toEqual({ ok: true });
    expect((await stored()).kinza).toEqual({ amount: 105, source: "rep" });
  });

  it("stores the sum when the total is not posted at all, and follows an edit of the same day", async () => {
    await saveClose(ahmed(), form({ ...base, can250: 74, can320: 31 }), { today: TODAY });
    expect((await stored()).kinza?.amount).toBe(105);
    await saveClose(ahmed(), form({ ...base, can250: 70, can320: 31 }), { today: TODAY });
    expect((await stored()).kinza?.amount).toBe(101);
  });

  it("a size an admin's upload set counts with the admin's figure; a total the admin set is never overwritten", async () => {
    await saveClose(ahmed(), form({ ...base, can250: 74, can320: 31 }), { today: TODAY });
    const [close] = await db.select().from(s.dailyCloses).where(and(eq(s.dailyCloses.userId, seed.repId), eq(s.dailyCloses.date, TODAY)));
    await db.update(s.closeLines).set({ amount: 80, source: "excel", repAmount: 74 }).where(and(eq(s.closeLines.closeId, close!.id), eq(s.closeLines.lineId, "can250")));
    await saveClose(ahmed(), form({ ...base, can250: 74, can320: 31 }), { today: TODAY });
    expect((await stored()).kinza?.amount).toBe(111);
    await db.update(s.closeLines).set({ amount: 200, source: "excel" }).where(and(eq(s.closeLines.closeId, close!.id), eq(s.closeLines.lineId, "kinza")));
    await saveClose(ahmed(), form({ ...base, can250: 74, can320: 31 }), { today: TODAY });
    expect((await stored()).kinza).toEqual({ amount: 200, source: "excel" });
  });

  it("without size lines the total is an ordinary line: the typed figure is stored", async () => {
    await db.update(s.targetLines).set({ active: false }).where(eq(s.targetLines.groupCode, "beverage"));
    await saveClose(ahmed(), form({ ...base, kinza: 42 }), { today: TODAY });
    expect((await stored()).kinza?.amount).toBe(42);
  });
});

describe("a close with sales only (no money)", () => {
  it("confirms, is marked money-not-entered, and shows so in the rep's history", async () => {
    expect(await saveClose(ahmed(), form({ bev: 100, food: 1000 }, { moneyEntered: false }), { today: TODAY })).toEqual({ ok: true });
    const saved = await getClose(ahmed(), TODAY);
    expect(saved).toMatchObject({ moneyEntered: false, cashSales: 0, collections: 0, draft: false });
    const day = (await getHistoryDays(ahmed(), 2026, 11)).find((d) => d.date === TODAY);
    expect(day).toMatchObject({ moneyEntered: false });
  });

  it("entering the money later on the same day works and clears the flag", async () => {
    await saveClose(ahmed(), form({ bev: 100, food: 1000 }, { moneyEntered: false }), { today: TODAY });
    expect(await saveClose(ahmed(), form({ bev: 100, food: 1000, coll: 500 }, { moneyEntered: true, cashSales: 1200, collections: 500 }), { today: TODAY })).toEqual({ ok: true });
    expect(await getClose(ahmed(), TODAY)).toMatchObject({ moneyEntered: true, cashSales: 1200, collections: 500 });
    const day = (await getHistoryDays(ahmed(), 2026, 11)).find((d) => d.date === TODAY);
    expect(day).toMatchObject({ moneyEntered: true, cashToHandOver: 1700 });
  });

  it("money that is entered is still checked: a negative cash figure is refused", async () => {
    expect(await saveClose(ahmed(), form({ bev: 100, food: 1000 }, { cashSales: -1 }), { today: TODAY })).toEqual({ ok: false, errors: { cashSales: "negative" } });
  });
});
