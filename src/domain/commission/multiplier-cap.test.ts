import { describe, expect, it } from "vitest";
import { demoComponents, demoInput, demoScheme } from "./demo-fixture";
import { evaluateScheme, factorText } from "./evaluate";
import { inputAtFullTarget, nearestWin } from "./project";
import type { Component, Scheme, SchemeInput } from "./types";

const scheme = (components: Component[]): Scheme => ({ id: "s", name: "s", components });
const row = (s: Scheme, input: SchemeInput, id: string) => {
  const r = evaluateScheme(s, input).results.find((x) => x.componentId === id);
  if (!r) throw new Error(`no result for ${id}`);
  return r;
};
const tiered = (id: string, lineId: string, at100: number): Component => ({
  id,
  type: "tiered",
  label: id,
  lineId,
  tiers: [{ minPct: 100, pay: { kind: "fixed", amount: at100 } }],
});
const lineCond = (lineId: string, minPct: number) => ({ kind: "line_pct_at_least" as const, lineId, minPct });
const mult = (id: string, factorTenths: number, appliesTo: string[], minPct = 110, lineId = "a"): Component => ({
  id,
  type: "multiplier",
  label: id,
  condition: lineCond(lineId, minPct),
  factorTenths,
  appliesTo,
});
const input = (lines: Record<string, [number, number]>): SchemeInput => ({
  lines: Object.fromEntries(Object.entries(lines).map(([k, [target, achieved]]) => [k, { target, achieved }])),
  focus: {},
});

describe("the demo scheme (categories, gate, package incentive, 3,500 SAR cap)", () => {
  it("at 100% pays 2,500 SAR plus the package incentive, under the cap", () => {
    const e = evaluateScheme(demoScheme, demoInput(100));
    expect(e.total).toBe(250_000 + 40_000);
    expect(row(demoScheme, demoInput(100), "cap")).toMatchObject({ amount: 0, reason: "under_cap", detail: { cap: 350_000, base: 290_000 } });
  });
  it("at 110% earns 5,000 SAR plus the incentive and the cap takes the rest, shown as its own row", () => {
    const e = evaluateScheme(demoScheme, demoInput(110, 110));
    const before = 500_000 + 44_000;
    expect(row(demoScheme, demoInput(110, 110), "cap")).toMatchObject({
      amount: -(before - 350_000),
      reason: "capped",
      detail: { cap: 350_000, base: before, lost: before - 350_000, scope: "scheme" },
    });
    expect(e.total).toBe(350_000);
  });
  it("one category under 100% blocks all three tiers but not the package incentive", () => {
    const i = demoInput(110);
    i.lines.water_1 = { target: 1000, achieved: 990 };
    const e = evaluateScheme(demoScheme, i);
    expect(e.results.filter((r) => r.reason === "blocked_by_gate").map((r) => r.componentId)).toEqual(["t_csd", "t_lrb", "t_water"]);
    expect(e.total).toBe(40_000);
  });
  it("the same scheme written with a ×2 multiplier at 110% gives the same amounts", () => {
    const single = demoComponents.map((c) => (c.type === "tiered" ? { ...c, tiers: c.tiers.slice(0, 1) } : c));
    const doubled = scheme([
      ...single,
      {
        id: "x2",
        type: "multiplier",
        label: "ضعف",
        condition: { kind: "all", conditions: ["csd", "lrb", "water"].map((g) => lineCond(`group:${g}`, 110)) },
        factorTenths: 20,
        appliesTo: ["t_csd", "t_lrb", "t_water"],
      },
    ]);
    expect(evaluateScheme(doubled, demoInput(100)).total).toBe(290_000);
    expect(row(doubled, demoInput(110, 110), "x2")).toMatchObject({ amount: 250_000, reason: "multiplier_met", detail: { factorTenths: 20, base: 250_000 } });
    expect(evaluateScheme(doubled, demoInput(110, 110)).total).toBe(350_000);
  });
});

describe("multiplier", () => {
  it("adds the extra as its own row and leaves the component's row unchanged", () => {
    const s = scheme([tiered("t", "a", 1000), mult("m", 20, ["t"])]);
    const e = evaluateScheme(s, input({ a: [100, 110] }));
    expect(e.results.map((r) => [r.componentId, r.amount])).toEqual([
      ["t", 1000],
      ["m", 1000],
    ]);
    expect(e.total).toBe(2000);
  });
  it("is not met below its threshold and says what is needed", () => {
    const r = row(scheme([tiered("t", "a", 1000), mult("m", 20, ["t"])]), input({ a: [100, 105] }), "m");
    expect(r).toMatchObject({ amount: 0, reason: "multiplier_not_met", detail: { factorTenths: 20, parts: [{ lineId: "a", pct: 105, minPct: 110, needed: 110, met: false }] } });
  });
  it("lists every leaf of an `all` condition", () => {
    const s = scheme([
      tiered("t", "a", 1000),
      { id: "m", type: "multiplier", label: "m", condition: { kind: "all", conditions: [lineCond("a", 110), lineCond("b", 110)] }, factorTenths: 20, appliesTo: ["t"] },
    ]);
    const r = row(s, input({ a: [100, 120], b: [100, 100] }), "m");
    expect(r.reason).toBe("multiplier_not_met");
    expect(r.detail.parts?.map((p) => p.met)).toEqual([true, false]);
  });
  it("a one-decimal factor rounds half up to the halala: 1.5 × 333 is 499.5, so 167 extra", () => {
    const s = scheme([{ id: "p", type: "per_unit", label: "p", lineId: "a", rate: { kind: "per_case", amount: 333 } }, mult("m", 15, ["p"], 100)]);
    expect(row(s, input({ a: [1, 1] }), "m").amount).toBe(167);
  });
  it("a zero target never meets the condition", () => {
    const r = row(scheme([tiered("t", "b", 1000), mult("m", 20, ["t"], 110, "a")]), input({ a: [0, 500], b: [100, 100] }), "m");
    expect(r.reason).toBe("multiplier_not_met");
    expect(r.amount).toBe(0);
  });
  it("does not stack: the largest met factor wins on a component, the other pays nothing for it", () => {
    const s = scheme([tiered("t", "a", 1000), mult("m15", 15, ["t"], 105), mult("m20", 20, ["t"], 110)]);
    const at110 = evaluateScheme(s, input({ a: [100, 110] }));
    expect(at110.results.map((r) => r.amount)).toEqual([1000, 0, 1000]);
    expect(at110.total).toBe(2000);
    const at107 = evaluateScheme(s, input({ a: [100, 107] }));
    expect(at107.total).toBe(1500);
  });
  it("multiplies a component the gate blocks by nothing", () => {
    const s = scheme([
      tiered("t", "a", 1000),
      { id: "g", type: "gate", label: "g", condition: lineCond("b", 100), appliesTo: ["t"] },
      mult("m", 20, ["t"]),
    ]);
    const e = evaluateScheme(s, input({ a: [100, 120], b: [100, 50] }));
    expect(row(s, input({ a: [100, 120], b: [100, 50] }), "m")).toMatchObject({ amount: 0, reason: "multiplier_met", detail: { base: 0 } });
    expect(e.total).toBe(0);
  });
  it("can double a bonus too", () => {
    const s = scheme([
      { id: "b", type: "bonus", label: "b", condition: lineCond("a", 100), amount: 500, startsOn: "2026-11-01", endsOn: "2026-11-30" },
      mult("m", 20, ["b"]),
    ]);
    expect(evaluateScheme(s, input({ a: [100, 110] })).total).toBe(1000);
  });
  it("ignores an id the scheme no longer has (a carried scheme drops ended bonuses)", () => {
    const s = scheme([tiered("t", "a", 1000), mult("m", 20, ["gone", "t"])]);
    expect(evaluateScheme(s, input({ a: [100, 110] })).total).toBe(2000);
  });
  it("factorText writes tenths as a factor", () => {
    expect([factorText(20), factorText(15), factorText(11), factorText(100)]).toEqual(["2", "1.5", "1.1", "10"]);
  });
});

describe("cap", () => {
  it("a cap on components limits them after their multiplier and shows the loss", () => {
    const s = scheme([
      tiered("t", "a", 1500),
      tiered("u", "a", 100),
      mult("m", 20, ["t"]),
      { id: "c", type: "cap", label: "c", amount: 2000, appliesTo: ["t"] },
    ]);
    const e = evaluateScheme(s, input({ a: [100, 110] }));
    expect(row(s, input({ a: [100, 110] }), "c")).toMatchObject({ amount: -1000, reason: "capped", detail: { cap: 2000, base: 3000, lost: 1000, scope: "components" } });
    expect(e.total).toBe(2000 + 100);
  });
  it("a cap on the whole scheme is applied after the component caps, wherever it is listed", () => {
    const s = scheme([
      { id: "all", type: "cap", label: "all", amount: 2500 },
      tiered("t", "a", 3000),
      tiered("u", "a", 1000),
      { id: "c", type: "cap", label: "c", amount: 2000, appliesTo: ["t"] },
    ]);
    const e = evaluateScheme(s, input({ a: [100, 100] }));
    expect(e.results.map((r) => [r.componentId, r.amount])).toEqual([
      ["all", -500],
      ["t", 3000],
      ["u", 1000],
      ["c", -1000],
    ]);
    expect(e.total).toBe(2500);
  });
  it("is under the cap when the amount is equal to it", () => {
    const s = scheme([tiered("t", "a", 2000), { id: "c", type: "cap", label: "c", amount: 2000 }]);
    expect(row(s, input({ a: [100, 100] }), "c")).toMatchObject({ amount: 0, reason: "under_cap" });
  });
  it("never makes the total negative", () => {
    const s = scheme([tiered("t", "a", 2000), { id: "c", type: "cap", label: "c", amount: 1 }]);
    expect(evaluateScheme(s, input({ a: [100, 0] })).total).toBe(0);
    expect(evaluateScheme(s, input({ a: [100, 100] })).total).toBe(1);
  });
  it("refuses an amount too large to compute exactly", () => {
    const big = Number.MAX_SAFE_INTEGER - 10;
    const s = scheme([
      { id: "p", type: "per_unit", label: "p", lineId: "a", rate: { kind: "per_case", amount: 1 } },
      mult("m", 100, ["p"], 1),
    ]);
    expect(() => evaluateScheme(s, input({ a: [1, big] }))).toThrow(RangeError);
  });
});

describe("projection with multipliers and caps", () => {
  it("nearestWin points at the multiplier's threshold and its gain respects the cap", () => {
    const s = scheme([tiered("t", "a", 1000), mult("m", 20, ["t"]), { id: "c", type: "cap", label: "c", amount: 1600 }]);
    const n = nearestWin(s, input({ a: [100, 105] }));
    expect(n).toMatchObject({ componentId: "m", lineId: "a", gap: 5, gain: 600 });
  });
  it("inputAtFullTarget raises a focus item named by a multiplier", () => {
    const s = scheme([
      tiered("t", "a", 1000),
      { id: "m", type: "multiplier", label: "m", condition: { kind: "focus_at_least", focusItemId: "f", min: 50 }, factorTenths: 20, appliesTo: ["t"] },
    ]);
    const full = inputAtFullTarget(s, { lines: { a: { target: 100, achieved: 10 } }, focus: {} });
    expect(full.focus.f).toEqual({ achieved: 50 });
    expect(evaluateScheme(s, full).total).toBe(2000);
  });
});
