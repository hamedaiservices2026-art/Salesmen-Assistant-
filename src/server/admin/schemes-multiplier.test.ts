import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Component } from "@/domain/commission";
import { sampleScheme } from "@/domain/commission/sample-fixture";
import type { Ctx } from "@/server/ctx";
import { Forbidden, type Role } from "@/server/auth/roles";
import { getCommissionView } from "@/server/repos/commission";
import { saveLine } from "./lines";
import { previewScheme, publishScheme, saveDraft } from "./schemes";

let db: Db;
let seed: SeedResult;
beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const DEC = { year: 2026, month: 12 };
const ctxOf = (userId: string, role: Role, companyId = "demo-co"): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const admin = () => ctxOf(seed.adminId, "admin");
const ahmed = () => ctxOf("ahmed", "rep");

/** The sample scheme without its November-only bonus, plus a ×2 on c_food from food ≥ 1% and a whole-plan cap. */
const withMultiplierAndCap = (cap: number): Component[] => [
  ...sampleScheme.components.filter((c) => c.id !== "c_mango"),
  { id: "x2", type: "multiplier", label: "ضعف", condition: { kind: "line_pct_at_least", lineId: "food", minPct: 1 }, factorTenths: 20, appliesTo: ["c_food"] },
  { id: "cap", type: "cap", label: "حد أعلى", amount: cap },
];

describe("schemes with a multiplier and a cap (server)", () => {
  it("are saved, published and evaluated on the rep's screen; the preview equals it", async () => {
    const components = withMultiplierAndCap(1_000);
    const preview = await previewScheme(admin(), { ...DEC, components, repId: "ahmed", today: "2026-12-05" });
    expect(await saveDraft(admin(), { ...DEC, components, expectedVersion: 0, expectedDraftRev: 0 })).toEqual({ ok: true, draftRev: 1 });
    expect(await publishScheme(admin(), { ...DEC, expectedVersion: 0, expectedDraftRev: 1 })).toEqual({ ok: true, version: 1 });
    const view = await getCommissionView(ahmed(), { ...DEC, today: "2026-12-05" });
    expect(view.scheme?.components).toEqual(components);
    expect(preview).toEqual({ ok: true, actual: view.actual, projected: view.projected, atFullTarget: view.atFullTarget, nearest: view.nearest });
    const reasons = Object.fromEntries(view.atFullTarget.results.map((r) => [r.componentId, r.reason]));
    expect(reasons.x2).toBe("multiplier_met");
    expect(reasons.cap).toBe("capped");
    expect(view.atFullTarget.total).toBe(1_000);
  });

  it("a rep or supervisor cannot save one", async () => {
    for (const ctx of [ahmed(), ctxOf("sami", "supervisor")]) {
      await expect(saveDraft(ctx, { ...DEC, components: withMultiplierAndCap(1), expectedVersion: 0, expectedDraftRev: 0 })).rejects.toThrow(Forbidden);
    }
  });

  it("another company's admin cannot name the demo company's line in a multiplier condition", async () => {
    await db.insert(s.users).values({ id: "other-admin", companyId: "other-co", role: "admin", name: "Other Admin", login: "admin@other.test" });
    const other = ctxOf("other-admin", "admin", "other-co");
    const own: Component[] = [
      { id: "t", type: "tiered", label: "مبيعات", lineId: "other-line", tiers: [{ minPct: 90, pay: { kind: "fixed", amount: 1 } }] },
      { id: "m", type: "multiplier", label: "ضعف", condition: { kind: "line_pct_at_least", lineId: "food", minPct: 110 }, factorTenths: 20, appliesTo: ["t"] },
    ];
    expect(await saveDraft(other, { ...DEC, components: own, expectedVersion: 0, expectedDraftRev: 0 })).toEqual({
      ok: false,
      issues: [{ path: "components.1.condition.lineId", code: "unknown_line" }],
    });
  });

  it("a line named only by a multiplier's condition is in use (locked like a gate's)", async () => {
    const r = await saveLine(admin(), { code: "juice", nameAr: "عصير", nameEn: "Juice", nameUr: "جوس", unit: "cases", kind: "sales", sort: 9, active: true });
    if (!r.ok) throw new Error("line not created");
    const components: Component[] = [
      { id: "t", type: "tiered", label: "مشروبات", lineId: "bev", tiers: [{ minPct: 90, pay: { kind: "fixed", amount: 1 } }] },
      { id: "m", type: "multiplier", label: "ضعف", condition: { kind: "line_pct_at_least", lineId: r.id, minPct: 110 }, factorTenths: 20, appliesTo: ["t"] },
    ];
    expect((await saveDraft(admin(), { ...DEC, components, expectedVersion: 0, expectedDraftRev: 0 })).ok).toBe(true);
    expect(await saveLine(admin(), { id: r.id, code: "juice", nameAr: "عصير", nameEn: "Juice", nameUr: "جوس", unit: "value", kind: "sales", sort: 9, active: true })).toEqual({
      ok: false,
      errors: { unit: "in_use" },
    });
  });

  it("a server issue on a factor or an overlapping cap comes back as an issue, nothing stored", async () => {
    const bad: Component[] = [
      ...withMultiplierAndCap(100),
      { id: "cap2", type: "cap", label: "حد ثان", amount: 50 },
    ].map((c) => (c.id === "x2" ? { ...c, factorTenths: 10 } : c)) as Component[];
    expect(await saveDraft(admin(), { ...DEC, components: bad, expectedVersion: 0, expectedDraftRev: 0 })).toEqual({
      ok: false,
      issues: [
        { path: "components.4.factorTenths", code: "bad_factor" },
        { path: "components.6.appliesTo", code: "cap_overlap" },
      ],
    });
  });
});
