import { describe, expect, it } from "vitest";
import { demoComponents } from "./demo-fixture";
import { sampleScheme } from "./sample-fixture";
import { referencedFocusIds, referencedGroupCodes, referencedLineIds, validateComponents, type SchemeIssueCode, type SchemeRefs } from "./validate";

const refs: SchemeRefs = {
  lines: [
    { id: "bev", unit: "cases", kind: "sales" },
    { id: "food", unit: "value", kind: "sales" },
    { id: "coll", unit: "value", kind: "collection" },
  ],
  focus: [{ id: "cola", startsOn: "2026-11-01", endsOn: "2026-11-30" }],
  period: { start: "2026-11-01", end: "2026-11-30" },
};
const tiered = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  type: "tiered",
  label: "شرائح",
  lineId: "bev",
  tiers: [{ minPct: 90, pay: { kind: "fixed", amount: 1000 } }],
  ...over,
});
const gate = (over: Record<string, unknown> = {}) => ({
  id: "g1",
  type: "gate",
  label: "شرط",
  condition: { kind: "line_pct_at_least", lineId: "coll", minPct: 60 },
  appliesTo: ["c1"],
  ...over,
});
const multiplier = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  type: "multiplier",
  label: "ضعف",
  condition: { kind: "line_pct_at_least", lineId: "bev", minPct: 110 },
  factorTenths: 20,
  appliesTo: ["c1"],
  ...over,
});
const cap = (over: Record<string, unknown> = {}) => ({ id: "k1", type: "cap", label: "حد", amount: 350_000, ...over });

function issuesOf(raw: unknown, r: SchemeRefs = refs) {
  const v = validateComponents(raw, r);
  return v.ok ? [] : v.issues;
}
function expectOnly(raw: unknown, code: SchemeIssueCode, path: string) {
  expect(issuesOf(raw)).toEqual([{ path, code }]);
}

describe("validateComponents: multiplier and cap", () => {
  it("accepts a multiplier, a component cap and a whole-scheme cap", () => {
    const comps = [tiered(), tiered({ id: "c2" }), multiplier({ appliesTo: ["c1", "c2"] }), cap({ appliesTo: ["c1"] }), cap({ id: "k2" })];
    expect(validateComponents(comps, refs)).toEqual({ ok: true, components: comps });
  });
  it("accepts the demo scheme (categories, gate with three conditions, per-case packages, cap)", () => {
    const demoRefs: SchemeRefs = {
      lines: ["csd_1", "csd_2", "lrb_1", "water_1", "pkg_can", "pkg_pet"].map((id) => ({ id, unit: "cases" as const, kind: "sales" as const })),
      groups: [
        { code: "csd", unit: "cases", lineIds: ["csd_1", "csd_2"] },
        { code: "lrb", unit: "cases", lineIds: ["lrb_1"] },
        { code: "water", unit: "cases", lineIds: ["water_1"] },
      ],
      focus: [],
      period: refs.period,
    };
    expect(issuesOf(demoComponents, demoRefs)).toEqual([]);
  });
  it("checks every leaf of a multiplier's `all` condition", () => {
    const all = {
      kind: "all",
      conditions: [
        { kind: "line_pct_at_least", lineId: "bev", minPct: 110 },
        { kind: "line_pct_at_least", lineId: "zzz", minPct: 110 },
      ],
    };
    expectOnly([tiered(), multiplier({ condition: all })], "unknown_line", "components.1.condition.conditions.1.lineId");
    expectOnly([tiered(), multiplier({ condition: { kind: "all", conditions: [all.conditions[0]] } })], "empty_all", "components.1.condition.conditions");
  });
  it("bad_factor: not more than 1×, above 10×, or not whole tenths", () => {
    for (const f of [10, 0, -20, 101, 15.5]) expectOnly([tiered(), multiplier({ factorTenths: f })], "bad_factor", "components.1.factorTenths");
    for (const f of [11, 15, 20, 100]) expect(issuesOf([tiered(), multiplier({ factorTenths: f })])).toEqual([]);
  });
  it("a gate, multiplier or cap may only list paying components", () => {
    expectOnly([tiered(), multiplier({ appliesTo: ["zzz"] })], "gate_unknown_target", "components.1.appliesTo.0");
    expectOnly([tiered(), gate(), multiplier({ appliesTo: ["g1"] })], "gate_unknown_target", "components.2.appliesTo.0");
    expectOnly([tiered(), multiplier(), cap({ appliesTo: ["m1"] })], "gate_unknown_target", "components.2.appliesTo.0");
    expectOnly([tiered(), cap(), gate({ appliesTo: ["k1"] })], "gate_unknown_target", "components.2.appliesTo.0");
    expectOnly([tiered(), multiplier(), gate({ appliesTo: ["m1"] })], "gate_unknown_target", "components.2.appliesTo.0");
    expectOnly([tiered(), multiplier({ appliesTo: [] })], "shape", "components.1.appliesTo");
    expectOnly([tiered(), cap({ appliesTo: [] })], "shape", "components.1.appliesTo");
  });
  it("cap amount: a whole amount of at least 1 halala", () => {
    for (const a of [0, -1, 1.5]) expectOnly([tiered(), cap({ amount: a })], "bad_amount", "components.1.amount");
  });
  it("cap_overlap: a component in two caps, or two whole-scheme caps", () => {
    expectOnly([tiered(), cap({ appliesTo: ["c1"] }), cap({ id: "k2", appliesTo: ["c1"] })], "cap_overlap", "components.2.appliesTo.0");
    expectOnly([tiered(), cap(), cap({ id: "k2" })], "cap_overlap", "components.2.appliesTo");
  });
  it("a multiplier's lines, categories and focus items are read for locking like a gate's", () => {
    const m = multiplier({
      condition: {
        kind: "all",
        conditions: [
          { kind: "line_pct_at_least", lineId: "food", minPct: 1 },
          { kind: "line_pct_at_least", lineId: "group:csd", minPct: 1 },
          { kind: "focus_at_least", focusItemId: "cola", min: 1 },
        ],
      },
    });
    expect(referencedLineIds([m])).toEqual(["food"]);
    expect(referencedGroupCodes([m])).toEqual(["csd"]);
    expect(referencedFocusIds([m])).toEqual(["cola"]);
    expect(referencedLineIds([cap({ appliesTo: ["c1"] })])).toEqual([]);
  });
  it("old stored schemes stay valid unchanged", () => {
    const old = sampleScheme.components;
    const r = validateComponents(old, {
      ...refs,
      lines: [...refs.lines, { id: "cov", unit: "outlets", kind: "coverage" }],
      focus: [...refs.focus, { id: "mango", startsOn: "2026-11-01", endsOn: "2026-11-20" }],
    });
    expect(r).toEqual({ ok: true, components: old });
  });
});
