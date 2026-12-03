// Synthetic FMCG-style scheme shared by the multiplier and cap tests and the scheme docs
// (docs/commission-rules.md). Amounts are halalas: 120 000 is 1,200 SAR.
import type { Component, Scheme, SchemeInput } from "./types";

const tier = (at100: number, at110: number) => [
  { minPct: 100, pay: { kind: "fixed" as const, amount: at100 } },
  { minPct: 110, pay: { kind: "fixed" as const, amount: at110 } },
];

/** CSD 1,200/2,400, LRB-Other 600/1,200, Water 700/1,400 at 100%/110%; all three ≥ 100% or nothing; 2 SAR a case on two packages; at most 3,500 SAR. */
export const demoComponents: Component[] = [
  { id: "t_csd", type: "tiered", label: "مشروبات غازية", lineId: "group:csd", tiers: tier(120_000, 240_000) },
  { id: "t_lrb", type: "tiered", label: "مشروبات أخرى", lineId: "group:lrb", tiers: tier(60_000, 120_000) },
  { id: "t_water", type: "tiered", label: "مياه", lineId: "group:water", tiers: tier(70_000, 140_000) },
  {
    id: "g_all",
    type: "gate",
    label: "الثلاث فئات 100%",
    condition: {
      kind: "all",
      conditions: [
        { kind: "line_pct_at_least", lineId: "group:csd", minPct: 100 },
        { kind: "line_pct_at_least", lineId: "group:lrb", minPct: 100 },
        { kind: "line_pct_at_least", lineId: "group:water", minPct: 100 },
      ],
    },
    appliesTo: ["t_csd", "t_lrb", "t_water"],
  },
  { id: "p_can", type: "per_unit", label: "حافز علب", lineId: "pkg_can", rate: { kind: "per_case", amount: 200 } },
  { id: "p_pet", type: "per_unit", label: "حافز عبوات", lineId: "pkg_pet", rate: { kind: "per_case", amount: 200 } },
  { id: "cap", type: "cap", label: "الحد الأعلى", amount: 350_000 },
];
export const demoScheme: Scheme = { id: "demo", name: "demo", components: demoComponents };

/** Every category at `pct`% of its 1 000-case target; each package line at 100 cases (no target needed for a per-case rate). */
export function demoInput(pct: number, pkgCases = 100): SchemeInput {
  const at = (target: number) => ({ target, achieved: (target * pct) / 100 });
  return {
    lines: {
      csd_1: at(600),
      csd_2: at(400),
      lrb_1: at(1000),
      water_1: at(1000),
      pkg_can: { target: 0, achieved: pkgCases },
      pkg_pet: { target: 0, achieved: pkgCases },
    },
    focus: {},
    groups: { csd: ["csd_1", "csd_2"], lrb: ["lrb_1"], water: ["water_1"] },
  };
}
