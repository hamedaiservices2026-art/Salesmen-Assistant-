import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { getMonthView } from "./month-view";
import { getCommissionView } from "./commission";
import { loadTargets } from "./month-data";
import { applyTargets, getTargetGrid } from "@/server/admin/targets";
import { getSchemeEditor } from "@/server/admin/schemes";
import { setLineActive } from "@/server/admin/lines";

let db: Db;
let seed: SeedResult;
const DEC = { year: 2026, month: 12, today: "2026-12-01" };

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const ahmed = (): Ctx => ({ db, companyId: seed.companyId, userId: seed.repId, role: "rep", locale: "ar", timeZone: "Asia/Riyadh" });
const admin = (): Ctx => ({ db, companyId: seed.companyId, userId: seed.adminId, role: "admin", locale: "ar", timeZone: "Asia/Riyadh" });

describe("targets carried forward into a month without its own", () => {
  it("December uses November's targets on the rep's screen and says so", async () => {
    const view = await getMonthView(ahmed(), DEC);
    expect(view.lines.find((l) => l.lineId === "bev")?.target).toBe(3000);
    expect(view.targetsFrom).toEqual({ year: 2026, month: 11 });
    const nov = await getMonthView(ahmed(), { year: 2026, month: 11, today: "2026-11-14" });
    expect(nov.targetsFrom).toBeNull();
  });

  it("B3: once the admin enters any December target for the rep, only December's targets count", async () => {
    expect(await applyTargets(admin(), { year: 2026, month: 12, source: "form", entries: [{ userId: seed.repId, lineId: "bev", amount: 3500 }] })).toEqual({ ok: true, changed: 1 });
    const view = await getMonthView(ahmed(), DEC);
    expect(view.lines.find((l) => l.lineId === "bev")?.target).toBe(3500);
    // food was not entered for December: no target (not November's), and nothing says "carried".
    expect(view.lines.find((l) => l.lineId === "food")?.target).toBe(0);
    expect(view.lines.find((l) => l.lineId === "food")?.pace.status).toBe("no_target");
    expect(view.targetsFrom).toBeNull();
    // Another rep without December rows still carries November.
    const khaled = await getMonthView({ ...ahmed(), userId: "khaled" }, DEC);
    expect(khaled.lines.find((l) => l.lineId === "food")?.target).toBe(18_000_000);
    // November is not touched by a December target.
    const nov = await getMonthView(ahmed(), { year: 2026, month: 11, today: "2026-11-14" });
    expect(nov.lines.find((l) => l.lineId === "bev")?.target).toBe(3000);
  });

  it("B3: an explicit December 0 is a real zero: no carry from November, commission input target 0", async () => {
    expect(await applyTargets(admin(), { year: 2026, month: 12, source: "form", entries: [{ userId: seed.repId, lineId: "bev", amount: 0 }] })).toEqual({ ok: true, changed: 1 });
    const { targets, from } = await loadTargets(ahmed(), 2026, 12);
    expect(targets.get("bev")).toBe(0);
    expect(targets.has("bev")).toBe(true);
    expect(targets.has("food")).toBe(false);
    expect(from).toBeNull();
    const view = await getMonthView(ahmed(), DEC);
    expect(view.lines.find((l) => l.lineId === "bev")?.target).toBe(0);
    const comm = await getCommissionView(ahmed(), DEC);
    expect(comm.scheme?.id).toBe("scheme-2026-11");
    // the grid shows the stored 0, and nothing carried for Ahmed
    const grid = await getTargetGrid(admin(), { year: 2026, month: 12 });
    expect(grid.amounts[`${seed.repId}|bev`]).toBe(0);
    expect(grid.carried[`${seed.repId}|food`]).toBeUndefined();
    expect(grid.carried[`khaled|food`]).toBe(18_000_000);
  });

  it("chains: January still uses November when December has nothing", async () => {
    const jan = await getMonthView(ahmed(), { year: 2027, month: 1, today: "2027-01-03" });
    expect(jan.lines.find((l) => l.lineId === "bev")?.target).toBe(3000);
  });

  it("a line that is turned off is not carried; its own month's row still counts", async () => {
    const off = await loadTargets(ahmed(), 2026, 12, new Set(["bev", "coll"]));
    expect(off.targets.has("food")).toBe(false);
    expect(off.targets.get("bev")).toBe(3000);
  });

  it("a month before any target has none", async () => {
    const oct = await getMonthView(ahmed(), { year: 2026, month: 10, today: "2026-10-31" });
    expect(oct.lines.every((l) => l.kind === "coverage" || l.target === 0)).toBe(true);
    expect(oct.targetsFrom).toBeNull();
  });

  it("the admin grid shows the carried targets with the month they come from", async () => {
    const grid = await getTargetGrid(admin(), { year: 2026, month: 12 });
    expect(grid.amounts).toEqual({});
    expect(grid.carried[`${seed.repId}|bev`]).toBe(3000);
    expect(grid.carriedFrom).toEqual({ year: 2026, month: 11 });
  });
});

describe("the commission scheme carried forward", () => {
  it("December uses November's published scheme; publishing January changes neither November nor December", async () => {
    expect((await getCommissionView(ahmed(), DEC)).scheme?.id).toBe("scheme-2026-11");
    await db.insert(s.schemes).values({ id: "scheme-2027-01", companyId: seed.companyId, name: "Jan", year: 2027, month: 1, components: [], published: true, version: 1 });
    expect((await getCommissionView(ahmed(), DEC)).scheme?.id).toBe("scheme-2026-11");
    expect((await getCommissionView(ahmed(), { year: 2026, month: 11, today: "2026-11-14" })).scheme?.id).toBe("scheme-2026-11");
    expect((await getCommissionView(ahmed(), { year: 2027, month: 2, today: "2027-02-01" })).scheme?.id).toBe("scheme-2027-01");
  });

  it("a December draft does not replace the carried scheme until it is published", async () => {
    await db.insert(s.schemes).values({ id: "scheme-2026-12", companyId: seed.companyId, name: "Dec", year: 2026, month: 12, components: [], published: false, version: 0 });
    expect((await getCommissionView(ahmed(), DEC)).scheme?.id).toBe("scheme-2026-11");
  });

  it("the December editor starts from the carried scheme and names its month", async () => {
    const editor = await getSchemeEditor(admin(), { year: 2026, month: 12 });
    if (!editor.ok) throw new Error("editor");
    expect(editor.published).toBeNull();
    expect(editor.carried?.month).toBe(11);
    expect(editor.carried?.components.length).toBeGreaterThan(0);
    const nov = await getSchemeEditor(admin(), { year: 2026, month: 11 });
    if (!nov.ok) throw new Error("editor");
    expect(nov.carried).toBeNull();
  });

  it("turning off a line named by the scheme carried into this month is refused (R23b)", async () => {
    expect(await setLineActive(admin(), "bev", false, { today: "2026-12-05" })).toEqual({ ok: false, error: "in_scheme" });
    // Once December has its own published scheme without it, the November one no longer counts.
    await db.insert(s.schemes).values({ id: "scheme-2026-12", companyId: seed.companyId, name: "Dec", year: 2026, month: 12, components: [], published: true, version: 1 });
    expect(await setLineActive(admin(), "bev", false, { today: "2026-12-05" })).toEqual({ ok: true });
    const [line] = await db.select().from(s.targetLines).where(eq(s.targetLines.id, "bev"));
    expect(line?.active).toBe(false);
  });
});
