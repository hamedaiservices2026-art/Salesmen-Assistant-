import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import type { Role } from "@/server/auth/roles";
import { closeStamp, getClose, saveClose, type CloseForm } from "./closes";

let db: Db;
let seed: SeedResult;
const TODAY = "2026-11-14";
const KEY = "0b8f8f0e-2f6c-4f43-9a4e-2f1f0a3c9d11";

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const as = (userId: string, role: Role = "rep"): Ctx => ({ db, companyId: seed.companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const ahmed = () => as(seed.repId);

const form = (bev: number, date = TODAY): CloseForm => ({
  date,
  lines: { bev, food: 700_000, coll: 0 },
  focus: {},
  cashSales: 0,
  creditSales: 0,
  collections: 0,
  expenses: 0,
  loaded: 0,
  sold: 0,
  returned: 0,
  returns: [],
  note: "",
  moneyEntered: false,
});

async function bevOn(date: string, userId = seed.repId): Promise<number | undefined> {
  return (await getClose(as(userId), date))?.lines.bev;
}

const submissions = async () =>
  Number(((await db.execute(sql`select count(*)::int as n from close_submissions`)) as unknown as { rows: { n: number }[] }).rows[0]!.n);

describe("a close sent from the phone's queue with a submission key", () => {
  it("is applied once: a retry of the same key is recognised and changes nothing", async () => {
    expect(await saveClose(ahmed(), form(130), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({ ok: true });
    expect(await bevOn(TODAY)).toBe(130);
    // The rep then corrects the day online; the queued copy is retried (its answer was lost).
    expect(await saveClose(ahmed(), form(140), { today: TODAY })).toEqual({ ok: true });
    expect(await saveClose(ahmed(), form(130), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({ ok: true, duplicate: true });
    expect(await bevOn(TODAY)).toBe(140);
    expect(await submissions()).toBe(1);
  });

  it("two copies sent at the same moment (page and service worker) apply once", async () => {
    const results = await Promise.all([
      saveClose(ahmed(), form(130), { today: TODAY, submissionKey: KEY, base: { seen: null } }),
      saveClose(ahmed(), form(130), { today: TODAY, submissionKey: KEY, base: { seen: null } }),
    ]);
    expect(results.filter((r) => r.ok && !("duplicate" in r)).length).toBe(1);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await submissions()).toBe(1);
  });

  it("a refused close records no key, so the corrected copy with the same key is applied", async () => {
    const bad = await saveClose(ahmed(), { ...form(130), lines: { bev: -1 } }, { today: TODAY, submissionKey: KEY, base: { seen: null } });
    expect(bad).toEqual({ ok: false, errors: { "lines.bev": "negative" } });
    expect(await submissions()).toBe(0);
    expect(await saveClose(ahmed(), form(130), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({ ok: true });
  });

  it("the date gate runs at sync time on the server's today", async () => {
    // Queued for the 15th on a phone whose clock ran ahead: still the 14th on the server.
    expect(await saveClose(ahmed(), form(130, "2026-11-15"), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({
      ok: false,
      errors: { date: "future" },
    });
    expect(await saveClose(ahmed(), form(130, "2026-11-13"), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({
      ok: false,
      errors: { date: "not_selling_day" },
    });
    expect(await submissions()).toBe(0);
  });

  it("a bad key is refused", async () => {
    expect(await saveClose(ahmed(), form(130), { today: TODAY, submissionKey: "nope", base: { seen: null } })).toEqual({ ok: false, errors: { key: "invalid" } });
  });

  it("the same key from another rep is his own submission", async () => {
    expect(await saveClose(ahmed(), form(130), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({ ok: true });
    expect(await saveClose(as("khaled"), form(90), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({ ok: true });
    expect(await bevOn(TODAY, "khaled")).toBe(90);
  });
});

describe("conflicts: the server's close wins over a stale queued copy", () => {
  it("a queued copy made without seeing the day's confirmed close is not applied; it needs the rep's attention", async () => {
    // 12 Nov is already closed (seed): the phone filled it with no signal and never saw that close.
    const r = await saveClose(ahmed(), form(5, "2026-11-12"), { today: TODAY, submissionKey: KEY, base: { seen: null } });
    expect(r).toEqual({ ok: false, errors: { stale: "changed" } });
    expect(await bevOn("2026-11-12")).toBe(106);
    expect(await submissions()).toBe(0);
  });

  it("a copy based on the version it saw goes through; one based on an older version does not", async () => {
    const seen = await closeStamp(ahmed(), "2026-11-12");
    expect(seen).toEqual(expect.any(String));
    expect(await saveClose(ahmed(), form(107, "2026-11-12"), { today: TODAY, submissionKey: KEY, base: { seen } })).toEqual({ ok: true });
    expect(await bevOn("2026-11-12")).toBe(107);
    const other = "1c2f6a3b-9f1e-4c8a-8b0d-5e7f9a1b2c3d";
    expect(await saveClose(ahmed(), form(1, "2026-11-12"), { today: TODAY, submissionKey: other, base: { seen } })).toEqual({ ok: false, errors: { stale: "changed" } });
    expect(await bevOn("2026-11-12")).toBe(107);
  });

  it("over an admin upload's unconfirmed close the queued copy applies and the admin's line still wins", async () => {
    const closeId = "upload-close-ahmed-14";
    await db.insert(s.dailyCloses).values({ id: closeId, companyId: seed.companyId, userId: seed.repId, date: TODAY, source: "excel", status: "draft" });
    await db.insert(s.closeLines).values({ id: `${closeId}-bev`, companyId: seed.companyId, closeId, lineId: "bev", amount: 150, source: "excel" });
    expect(await saveClose(ahmed(), form(130), { today: TODAY, submissionKey: KEY, base: { seen: null } })).toEqual({ ok: true });
    const [line] = await db.select().from(s.closeLines).where(and(eq(s.closeLines.closeId, closeId), eq(s.closeLines.lineId, "bev")));
    expect(line).toMatchObject({ amount: 150, source: "excel", repAmount: 130 });
    const [close] = await db.select().from(s.dailyCloses).where(eq(s.dailyCloses.id, closeId));
    expect(close!.status).toBe("confirmed");
  });

  it("closeStamp is null for a day without a close and reads only the caller's own close", async () => {
    expect(await closeStamp(ahmed(), TODAY)).toBeNull();
    expect(await closeStamp(as("yousef"), "2026-11-12")).toBeNull();
  });
});
