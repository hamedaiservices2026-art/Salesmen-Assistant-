import { describe, expect, it } from "vitest";
import { evaluateScheme, type Component } from "@/domain/commission";
import { demoComponents } from "@/domain/commission/demo-fixture";
import en from "@/i18n/messages/en.json";
import { bpsText, describeComponents, fillAt, testInput, testRefs } from "./scheme-describe";

const copy = en.admin.schemes.describe as Record<string, string>;
const t = (key: string, values: Record<string, string | number> = {}) =>
  (copy[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? `{${k}}`));
const ctx = {
  names: { "group:csd": "CSD", "group:lrb": "LRB-Other", "group:water": "Water", pkg_can: "Can 330", pkg_pet: "PET 1L", t_csd: "CSD tiers", t_lrb: "LRB tiers", t_water: "Water tiers" },
  units: {},
  currency: "SAR",
};

describe("describeComponents", () => {
  it("reads the demo scheme in plain words", () => {
    const lines = describeComponents(demoComponents, t, ctx);
    expect(lines).toContain("مشروبات غازية: if CSD reaches 100% of target, the rep gets 1,200 SAR");
    expect(lines).toContain("مشروبات غازية: if CSD reaches 110% of target, the rep gets 2,400 SAR");
    expect(lines).toContain("الثلاث فئات 100%: CSD tiers, LRB tiers, Water tiers are paid only if CSD reaches 100% and LRB-Other reaches 100% and Water reaches 100%");
    expect(lines).toContain("حافز علب: 2 SAR for every unit of Can 330");
    expect(lines).toContain("الحد الأعلى: the whole plan pays at most 3,500 SAR");
  });
  it("describes a multiplier, a part cap, a percent of sales and a bonus", () => {
    const comps: Component[] = [
      { id: "m", type: "multiplier", label: "Double", condition: { kind: "line_pct_at_least", lineId: "group:csd", minPct: 110 }, factorTenths: 15, appliesTo: ["t_csd"] },
      { id: "k", type: "cap", label: "Max", amount: 100_000, appliesTo: ["t_csd", "t_lrb"] },
      { id: "p", type: "per_unit", label: "Value", lineId: "x", rate: { kind: "pct_of_value", bps: 50 }, abovePct: 90 },
      { id: "b", type: "bonus", label: "Extra", condition: { kind: "focus_at_least", focusItemId: "f", min: 30 }, amount: 5000, startsOn: "2026-11-01", endsOn: "2026-11-30" },
    ];
    expect(describeComponents(comps, t, ctx)).toEqual([
      "Double: if CSD reaches 110%, CSD tiers are multiplied by 1.5",
      "Max: CSD tiers, LRB tiers pay at most 1,000 SAR together",
      "Value: 0.5% of (not chosen) sales once it passes 90%",
      "Extra: 50 SAR if (not chosen) reaches 30",
    ]);
  });
  it("bpsText", () => {
    expect([bpsText(50), bpsText(125), bpsText(100), bpsText(10_000)]).toEqual(["0.5", "1.25", "1", "100"]);
  });
});

describe("test with numbers", () => {
  const refs = testRefs(demoComponents);
  it("lists each line or category the scheme names once", () => {
    expect(refs).toEqual({ lines: ["group:csd", "group:lrb", "group:water", "pkg_can", "pkg_pet"], focus: [] });
  });
  it("at 100% the demo scheme pays 2,500 SAR plus the package incentive; at 110% it is capped at 3,500", () => {
    const rows = Object.fromEntries(refs.lines.map((id) => [id, { target: "1000", achieved: "" }]));
    rows.pkg_can = { target: "", achieved: "100" };
    rows.pkg_pet = { target: "", achieved: "100" };
    const at100 = testInput(refs, fillAt(refs, rows, {}, 100), {});
    if (!at100.ok) throw new Error("unreadable");
    // fillAt leaves a line without a target alone, so the package counts stay as typed.
    expect(at100.input.lines.pkg_can).toEqual({ target: 0, achieved: 100 });
    expect(evaluateScheme({ id: "t", name: "t", components: demoComponents }, at100.input).total).toBe(250_000 + 40_000);
    const at110 = testInput(refs, fillAt(refs, rows, {}, 110), {});
    if (!at110.ok) throw new Error("unreadable");
    const e = evaluateScheme({ id: "t", name: "t", components: demoComponents }, at110.input);
    expect(e.total).toBe(350_000);
    expect(e.results.find((r) => r.componentId === "cap")).toMatchObject({ reason: "capped", amount: -(500_000 + 40_000 - 350_000) });
  });
  it("reports rows it cannot read, and reads money in the line's unit", () => {
    expect(testInput({ lines: ["a"], focus: [] }, { a: { target: "abc", achieved: "1" } }, {})).toEqual({ ok: false, bad: ["a"] });
    const r = testInput({ lines: ["v"], focus: ["f"] }, { v: { target: "1,000.50", achieved: "٥" }, f: { target: "", achieved: "3" } }, { v: "value" });
    expect(r).toEqual({ ok: true, input: { lines: { v: { target: 100_050, achieved: 500 } }, focus: { f: { achieved: 3 } } } });
  });
});
