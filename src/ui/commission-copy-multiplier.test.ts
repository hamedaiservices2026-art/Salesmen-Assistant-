import { describe, expect, it } from "vitest";
import type { ComponentResult } from "@/domain/commission";
import { explainResult } from "./commission-copy";

const t = (key: string, values?: Record<string, string | number>) => (values ? `${key}(${JSON.stringify(values)})` : key);
const names = { a: "CSD", b: "Water" };
const result = (reason: ComponentResult["reason"], amount: number, detail: ComponentResult["detail"]): ComponentResult => ({
  componentId: "c",
  label: "L",
  amount,
  reason,
  detail,
});

describe("explainResult: multiplier and cap reasons", () => {
  it("multiplier_met says the factor and the money it was applied to", () => {
    expect(explainResult(result("multiplier_met", 250_000, { factorTenths: 20, base: 250_000 }), t, names)).toBe(
      'reason.multiplier_met({"factor":"2","base":"2,500"})',
    );
  });
  it("multiplier_not_met names each threshold", () => {
    const out = explainResult(
      result("multiplier_not_met", 0, {
        factorTenths: 15,
        parts: [
          { lineId: "a", pct: 112, minPct: 110, achieved: 1120, needed: 1100, met: true },
          { lineId: "b", pct: 104, minPct: 110, achieved: 1040, needed: 1100, met: false },
        ],
      }),
      t,
      names,
    );
    expect(out).toContain('"factor":"1.5"');
    expect(out).toContain('reason.part({\\"name\\":\\"CSD\\",\\"pct\\":112,\\"minPct\\":110})');
    expect(out).toContain('reason.part({\\"name\\":\\"Water\\",\\"pct\\":104,\\"minPct\\":110})');
  });
  it("capped says the maximum and the amount above it that is not paid", () => {
    expect(explainResult(result("capped", -194_000, { cap: 350_000, base: 544_000, lost: 194_000, scope: "scheme" }), t, names)).toBe(
      'reason.capped({"cap":"3,500","lost":"1,940"})',
    );
  });
  it("under_cap says the maximum was not reached", () => {
    expect(explainResult(result("under_cap", 0, { cap: 350_000, base: 290_000, scope: "scheme" }), t, names)).toBe(
      'reason.under_cap({"cap":"3,500","base":"2,900"})',
    );
  });
});
