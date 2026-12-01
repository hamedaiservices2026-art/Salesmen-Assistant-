import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import type { Role } from "@/server/auth/roles";
import { Forbidden } from "@/server/auth/roles";
import { getHistoryMonths } from "./history";
import { getCommissionView } from "./commission";
import { getStatement, statementFor, statementMonths, statementReps } from "./statement";

let db: Db;
let seed: SeedResult;
const TODAY = "2026-12-01";
const NOV = { year: 2026, month: 11, today: TODAY };

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const as = (userId: string, role: Role, companyId = seed.companyId): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const ahmed = () => as(seed.repId, "rep");

describe("the monthly statement of a past month", () => {
  it("sales per line vs target, days, money and the commission the history screen shows", async () => {
    const st = await getStatement(ahmed(), NOV);
    expect(st.rep).toEqual({ id: seed.repId, name: "أحمد" });
    expect(st.current).toBe(false);
    const rows = st.sections.flatMap((x) => x.lines);
    expect(rows.find((l) => l.lineId === "bev")).toEqual({ lineId: "bev", target: 3000, achieved: 1140, pct: 38 });
    expect(rows.find((l) => l.lineId === "coll")?.achieved).toBe(17000 * 10 * 100 + 19000 * 100);
    expect(st.days.counts.closed).toBe(11);
    expect(st.days.rows).toHaveLength(30);
    // A past month has no "today": its last selling day without a close is missing.
    expect(st.days.rows.at(-1)).toMatchObject({ date: "2026-11-30", status: "missing" });
    expect(st.days.rows[0]).toMatchObject({ date: "2026-11-01", status: "closed", lines: { bev: 96 } });
    // The daily table adds up to the month's figures.
    expect(st.days.rows.reduce((a, d) => a + (d.lines.bev ?? 0), 0)).toBe(1140);
    expect(st.money).toMatchObject({ daysEntered: 11, daysNotEntered: 0, collections: (17000 * 10 + 19000) * 100, expenses: 0 });

    const [hist] = (await getHistoryMonths(ahmed(), { today: TODAY })).filter((m) => m.month === 11);
    expect(st.commission).not.toBeNull();
    expect(st.commission!.total).toBe(hist!.commission);
    expect(st.commission!.results.length).toBeGreaterThan(0);
    expect(st.scheme).toMatchObject({ name: expect.any(String), from: { year: 2026, month: 11 } });
  });

  it("the current month's commission equals the commission screen's earned figure", async () => {
    const now = { year: 2026, month: 11, today: "2026-11-14" };
    const st = await getStatement(ahmed(), now);
    expect(st.current).toBe(true);
    const view = await getCommissionView(ahmed(), now);
    expect(st.commission!.total).toBe(view.actual.total);
    expect(st.days.rows.at(-1)!.date).toBe("2026-11-14");
  });

  it("a later published scheme never changes a past month; a month without its own uses the carried one", async () => {
    const before = await getStatement(ahmed(), NOV);
    await db.insert(s.schemes).values({
      id: "scheme-2026-12", companyId: seed.companyId, name: "December", year: 2026, month: 12, published: true, version: 1,
      components: [{ id: "flat", type: "per_unit", label: "per case", lineId: "bev", rate: { kind: "per_case", amount: 999 } }],
    });
    const after = await getStatement(ahmed(), NOV);
    expect(after.commission).toEqual(before.commission);
    expect(after.scheme!.name).toBe(before.scheme!.name);
    const dec = await getStatement(ahmed(), { year: 2026, month: 12, today: "2026-12-01" });
    expect(dec.scheme).toMatchObject({ name: "December", from: { year: 2026, month: 12 } });
    await db.delete(s.schemes).where(eq(s.schemes.id, "scheme-2026-12"));
    const carried = await getStatement(ahmed(), { year: 2026, month: 12, today: "2026-12-01" });
    expect(carried.scheme!.from).toEqual({ year: 2026, month: 11 });
    expect(carried.targetsFrom).toEqual({ year: 2026, month: 11 });
  });

  it("a close with sales only shows as money not entered, never as zero cash", async () => {
    await db.update(s.dailyCloses).set({ moneyEntered: false }).where(eq(s.dailyCloses.id, "close-ahmed-2026-11-12"));
    const st = await getStatement(ahmed(), NOV);
    expect(st.money.daysNotEntered).toBe(1);
    expect(st.money.daysEntered).toBe(10);
    expect(st.money.collections).toBe(17000 * 10 * 100);
    expect(st.days.rows.find((d) => d.date === "2026-11-12")!.moneyEntered).toBe(false);
  });

  it("a selling day without a close after the first one is missing", async () => {
    await db.delete(s.closeLines).where(eq(s.closeLines.closeId, "close-ahmed-2026-11-05"));
    await db.delete(s.closeFocus).where(eq(s.closeFocus.closeId, "close-ahmed-2026-11-05"));
    await db.delete(s.dailyCloses).where(and(eq(s.dailyCloses.id, "close-ahmed-2026-11-05")));
    const st = await getStatement(ahmed(), NOV);
    expect(st.days.rows.find((d) => d.date === "2026-11-05")!.status).toBe("missing");
    expect(st.days.counts.missing).toBeGreaterThanOrEqual(1);
  });
});

describe("who may read which statement", () => {
  it("a rep reads only his own", async () => {
    expect((await statementFor(ahmed(), { repId: seed.repId, ...NOV }))?.rep.id).toBe(seed.repId);
    expect(await statementFor(ahmed(), { repId: "omar", ...NOV })).toBeNull();
    expect(await statementFor(ahmed(), { repId: seed.supervisorId, ...NOV })).toBeNull();
  });

  it("a supervisor reads himself and his team, not another team's rep", async () => {
    const sami = as(seed.supervisorId, "supervisor");
    expect((await statementFor(sami, { repId: seed.repId, ...NOV }))?.rep.id).toBe(seed.repId);
    expect((await statementFor(sami, { repId: "khaled", ...NOV }))?.rep.id).toBe("khaled");
    expect((await statementFor(sami, { repId: seed.supervisorId, ...NOV }))?.rep.id).toBe(seed.supervisorId);
    expect(await statementFor(sami, { repId: "omar", ...NOV })).toBeNull();
    expect((await statementReps(sami)).map((r) => r.id).sort()).toEqual([seed.repId, "khaled", seed.supervisorId].sort());
  });

  it("an admin reads any seller of his company, never another company's", async () => {
    const admin = as(seed.adminId, "admin");
    expect((await statementFor(admin, { repId: "omar", ...NOV }))?.rep.id).toBe("omar");
    expect(await statementFor(admin, { repId: seed.otherRepId, ...NOV })).toBeNull();
    expect(await statementFor(admin, { repId: seed.adminId, ...NOV })).toBeNull();
    const ids = (await statementReps(admin)).map((r) => r.id);
    expect(ids).toContain("omar");
    expect(ids).toContain(seed.supervisorId);
    expect(ids).not.toContain(seed.otherRepId);
    expect(ids).not.toContain(seed.adminId);
  });

  it("an owner and a rep get no rep list; an owner reads nothing", async () => {
    await expect(statementReps(ahmed())).rejects.toBeInstanceOf(Forbidden);
    const owner = as(seed.ownerId, "owner", "platform");
    await expect(statementFor(owner, { repId: seed.repId, ...NOV })).rejects.toBeInstanceOf(Forbidden);
  });

  it("a month after today's is refused", async () => {
    expect(await statementFor(ahmed(), { repId: seed.repId, year: 2027, month: 1, today: TODAY })).toBeNull();
  });

  it("the months offered: the rep's months, today's always, none later", async () => {
    const months = (await statementMonths(ahmed(), { repId: seed.repId, today: TODAY }))!;
    expect(months[0]).toEqual({ year: 2026, month: 12 });
    expect(months).toContainEqual({ year: 2026, month: 11 });
    expect(await statementMonths(ahmed(), { repId: "omar", today: TODAY })).toBeNull();
    expect(await statementMonths(as(seed.supervisorId, "supervisor"), { repId: "omar", today: TODAY })).toBeNull();
    expect(await statementMonths(as(seed.adminId, "admin"), { repId: seed.otherRepId, today: TODAY })).toBeNull();
  });
});
