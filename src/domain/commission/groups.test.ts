import { describe, expect, it } from "vitest";
import { evaluateScheme } from "./evaluate";
import { GROUP_REF_PREFIX, groupCodeOf, groupRef, metricOf } from "./groups";
import { inputAtFullTarget, nearestWin, projectInput } from "./project";
import { sampleInput, sampleScheme } from "./sample-fixture";
import type { Component, Scheme, SchemeInput } from "./types";
import { referencedGroupCodes, referencedLineIds, validateComponents, type SchemeRefs } from "./validate";

// Plan 4 B1: a component may name a category (`group:<code>`): the sum of that category's lines.

const sizes = (over: Partial<Record<"c185" | "c250" | "c320", { target: number; achieved: number }>> = {}): SchemeInput => ({
  lines: {
    c185: { target: 200, achieved: 90 },
    c250: { target: 600, achieved: 300 },
    c320: { target: 200, achieved: 110 },
    food: { target: 100, achieved: 10 },
    ...over,
  },
  focus: {},
  groups: { beverage: ["c185", "c250", "c320"], food: ["food"] },
});

const bevTiers: Component = {
  id: "c_bev",
  type: "tiered",
  label: "شرائح المشروبات",
  lineId: "group:beverage",
  tiers: [
    { minPct: 50, pay: { kind: "fixed", amount: 100_000 } },
    { minPct: 80, pay: { kind: "fixed", amount: 300_000 } },
  ],
};
const scheme = (...components: Component[]): Scheme => ({ id: "s", name: "s", components });

describe("group references", () => {
  it("parses and builds a reference", () => {
    expect(GROUP_REF_PREFIX).toBe("group:");
    expect(groupRef("beverage")).toBe("group:beverage");
    expect(groupCodeOf("group:beverage")).toBe("beverage");
    expect(groupCodeOf("bev")).toBeNull();
    expect(groupCodeOf("group:")).toBeNull();
  });

  it("a category's metric is the sum of its lines' targets and achieved", () => {
    expect(metricOf(sizes(), "group:beverage")).toEqual({ target: 1000, achieved: 500 });
    expect(metricOf(sizes(), "c250")).toEqual({ target: 600, achieved: 300 });
    // An unknown category or line: no target, nothing achieved.
    expect(metricOf(sizes(), "group:snacks")).toEqual({ target: 0, achieved: 0 });
    expect(metricOf({ lines: {}, focus: {} }, "group:beverage")).toEqual({ target: 0, achieved: 0 });
  });

  it("a size with an explicit 0 target adds 0, a line without a row adds nothing", () => {
    const input = sizes({ c185: { target: 0, achieved: 40 } });
    delete input.lines.c320;
    expect(metricOf(input, "group:beverage")).toEqual({ target: 600, achieved: 340 });
  });
});

describe("evaluate: a tiered component on a category", () => {
  it("pays on the category's percent (500 of 1000 = 50%)", () => {
    const ev = evaluateScheme(scheme(bevTiers), sizes());
    expect(ev.total).toBe(100_000);
    expect(ev.results[0]).toMatchObject({ reason: "tier", detail: { lineId: "group:beverage", pct: 50, tierMinPct: 50, achieved: 500 } });
  });

  it("no target on any size: no_target", () => {
    const zero = sizes({ c185: { target: 0, achieved: 1 }, c250: { target: 0, achieved: 1 }, c320: { target: 0, achieved: 1 } });
    expect(evaluateScheme(scheme(bevTiers), zero).results[0]).toMatchObject({ amount: 0, reason: "no_target" });
  });

  it("per_case on a category pays on the sum; a gate and a bonus leaf can name a category too", () => {
    const perCase: Component = { id: "p", type: "per_unit", label: "p", lineId: "group:beverage", rate: { kind: "per_case", amount: 100 } };
    const gate: Component = { id: "g", type: "gate", label: "g", condition: { kind: "line_pct_at_least", lineId: "group:beverage", minPct: 60 }, appliesTo: ["p"] };
    expect(evaluateScheme(scheme(perCase), sizes()).total).toBe(50_000);
    expect(evaluateScheme(scheme(perCase, gate), sizes()).results[0]).toMatchObject({ amount: 0, reason: "blocked_by_gate" });
    const bonus: Component = { id: "b", type: "bonus", label: "b", condition: { kind: "line_pct_at_least", lineId: "group:beverage", minPct: 50 }, amount: 7, startsOn: "2026-12-01", endsOn: "2026-12-31" };
    expect(evaluateScheme(scheme(bonus), sizes()).results[0]).toMatchObject({ amount: 7, reason: "bonus_met", detail: { lineId: "group:beverage", pct: 50, achieved: 500, needed: 500 } });
  });
});

describe("project: the category follows its projected lines", () => {
  const days = { total: 26, elapsed: 13 };
  it("projects each size, and the category is the sum of the projected sizes", () => {
    const p = projectInput(sizes(), days);
    expect(p.groups).toEqual(sizes().groups);
    expect(metricOf(p, "group:beverage")).toEqual({ target: 1000, achieved: 1000 });
    expect(evaluateScheme(scheme(bevTiers), p).total).toBe(300_000);
  });

  it("at full target every size reaches its target, so the category does too", () => {
    const full = inputAtFullTarget(scheme(bevTiers), sizes());
    expect(metricOf(full, "group:beverage")).toEqual({ target: 1000, achieved: 1000 });
  });

  it("the nearest win can be a category threshold", () => {
    const win = nearestWin(scheme(bevTiers), sizes({ c250: { target: 600, achieved: 260 } }));
    // 460 of 1000; 50% needs 500: gap 40, gain 100,000.
    expect(win).toEqual({ componentId: "c_bev", label: "شرائح المشروبات", lineId: "group:beverage", gap: 40, gain: 100_000 });
  });
});

describe("validate: a category reference", () => {
  const refs: SchemeRefs = {
    lines: [
      { id: "c185", unit: "cases", kind: "sales" },
      { id: "c250", unit: "cases", kind: "sales" },
      { id: "fv", unit: "value", kind: "sales" },
    ],
    groups: [
      { code: "beverage", unit: "cases", lineIds: ["c185", "c250"] },
      { code: "foodv", unit: "value", lineIds: ["fv"] },
    ],
    focus: [],
    period: { start: "2026-12-01", end: "2026-12-31" },
  };

  it("accepts a known category with the same unit rules as a line", () => {
    expect(validateComponents([bevTiers], refs)).toMatchObject({ ok: true });
    const pct: Component = { id: "f", type: "per_unit", label: "f", lineId: "group:foodv", rate: { kind: "pct_of_value", bps: 50 } };
    expect(validateComponents([pct], refs)).toMatchObject({ ok: true });
  });

  it("refuses an unknown category, and per_case / percent on the wrong unit", () => {
    expect(validateComponents([{ ...bevTiers, lineId: "group:snacks" }], refs)).toEqual({ ok: false, issues: [{ path: "components.0.lineId", code: "unknown_line" }] });
    const wrong: Component = { id: "f", type: "per_unit", label: "f", lineId: "group:beverage", rate: { kind: "pct_of_value", bps: 50 } };
    expect(validateComponents([wrong], refs)).toEqual({ ok: false, issues: [{ path: "components.0.rate.kind", code: "pct_needs_value" }] });
  });

  it("refuses a category when the refs carry no categories (an older caller)", () => {
    expect(validateComponents([bevTiers], { ...refs, groups: undefined })).toMatchObject({ ok: false });
  });

  it("referencedLineIds leaves category references out; referencedGroupCodes lists them", () => {
    const gate: Component = { id: "g", type: "gate", label: "g", condition: { kind: "all", conditions: [{ kind: "line_pct_at_least", lineId: "group:food", minPct: 60 }, { kind: "line_pct_at_least", lineId: "c185", minPct: 60 }] }, appliesTo: ["c_bev"] };
    expect(referencedLineIds([bevTiers, gate])).toEqual(["c185"]);
    expect(referencedGroupCodes([bevTiers, gate])).toEqual(["beverage", "food"]);
    expect(referencedGroupCodes("junk")).toEqual([]);
  });
});

describe("golden: schemes without a category give exactly the November figures", () => {
  it("adding categories to the input changes nothing for line-only schemes (41,400 / 347,855 / 640,000)", () => {
    const withGroups: SchemeInput = { ...sampleInput(), groups: { beverage: ["bev"], food: ["food"] } };
    for (const input of [sampleInput(), withGroups]) {
      expect(evaluateScheme(sampleScheme, input).total).toBe(41_400);
      expect(evaluateScheme(sampleScheme, projectInput(input, { total: 26, elapsed: 11 })).total).toBe(347_855);
      expect(evaluateScheme(sampleScheme, inputAtFullTarget(sampleScheme, input)).total).toBe(640_000);
      expect(nearestWin(sampleScheme, projectInput(input, { total: 26, elapsed: 11 }))).toMatchObject({ componentId: "c_bev", gap: 5, gain: 100_000 });
    }
  });
});
