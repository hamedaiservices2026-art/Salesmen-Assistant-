import { describe, expect, it } from "vitest";
import { demoComponents } from "@/domain/commission/demo-fixture";
import { fromComponents, isPayingCard, issueFieldKey, newCard, parseFactor, removeCard, toComponents, type FormRefs } from "./scheme-form";

const refs: FormRefs = {
  lines: [
    ...["csd_1", "csd_2", "lrb_1", "water_1", "pkg_can", "pkg_pet"].map((id) => ({ id, unit: "cases" as const, kind: "sales" as const })),
    ...["csd", "lrb", "water"].map((g) => ({ id: `group:${g}`, unit: "cases" as const, kind: "sales" as const })),
  ],
  focus: [],
  period: { start: "2026-11-01", end: "2026-11-30" },
};

describe("scheme form: multiplier and cap", () => {
  it("round-trips the demo scheme (categories, a three-way gate, per-case packages, a whole-plan cap)", () => {
    const cards = fromComponents(demoComponents, refs);
    expect(cards.map((c) => c.preset)).toEqual(["tiers", "tiers", "tiers", "gate", "rate", "rate", "cap"]);
    expect(toComponents(cards)).toEqual({ components: demoComponents, fieldErrors: {} });
  });
  it("round-trips a multiplier with a one-decimal factor and a cap on chosen parts", () => {
    const components = [
      demoComponents[0]!,
      {
        id: "m",
        type: "multiplier" as const,
        label: "ضعف",
        labelEn: "Double",
        condition: { kind: "line_pct_at_least" as const, lineId: "group:csd", minPct: 110 },
        factorTenths: 15,
        appliesTo: ["t_csd"],
      },
      { id: "k", type: "cap" as const, label: "حد", amount: 200_050, appliesTo: ["t_csd"] },
    ];
    const cards = fromComponents(components, refs);
    expect(cards[1]).toMatchObject({ preset: "multiplier", factor: "1.5", appliesTo: ["t_csd"] });
    expect(cards[2]).toMatchObject({ preset: "cap", capScope: "parts", amount: "2000.50" });
    expect(toComponents(cards)).toEqual({ components, fieldErrors: {} });
  });
  it("a new multiplier starts at ×2 from 110%, a new cap on the whole plan", () => {
    const m = newCard("multiplier", refs, refs.period);
    expect(m).toMatchObject({ type: "multiplier", factor: "2", leaves: [{ kind: "line", minPct: "110" }] });
    const c = newCard("cap", refs, refs.period);
    expect(c).toMatchObject({ type: "cap", capScope: "scheme", amount: "" });
  });
  it("names the missing fields of a multiplier and a cap", () => {
    const m = { ...newCard("multiplier", refs, refs.period), id: "m", label: { ar: "x", en: "", ur: "" }, factor: "" };
    const c = { ...newCard("cap", refs, refs.period), id: "c", label: { ar: "x", en: "", ur: "" }, capScope: "parts" as const };
    const { fieldErrors } = toComponents([m, c]);
    expect(fieldErrors).toMatchObject({ "m.factor": "required", "m.appliesTo": "required", "m.leaves.0.lineId": "required", "c.amount": "required", "c.appliesTo": "required" });
  });
  it("parseFactor reads one decimal at most, Arabic digits too", () => {
    expect(parseFactor("2")).toEqual({ value: 20 });
    expect(parseFactor("1.5")).toEqual({ value: 15 });
    expect(parseFactor("٢")).toEqual({ value: 20 });
    expect(parseFactor("1.25")).toEqual({ error: "invalid" });
    expect(parseFactor("x")).toEqual({ error: "invalid" });
    expect(parseFactor(" ")).toEqual({ error: "required" });
  });
  it("only paying cards can be chosen by a gate, multiplier or cap; removing one clears it from them", () => {
    const cards = fromComponents(demoComponents, refs);
    expect(cards.filter(isPayingCard).map((c) => c.id)).toEqual(["t_csd", "t_lrb", "t_water", "p_can", "p_pet"]);
    const after = removeCard(cards, "t_lrb");
    expect(after.find((c) => c.id === "g_all")!.appliesTo).toEqual(["t_csd", "t_water"]);
  });
  it("maps a server factor issue to the factor field", () => {
    const cards = fromComponents([demoComponents[0]!, { id: "m", type: "multiplier", label: "m", condition: { kind: "line_pct_at_least", lineId: "group:csd", minPct: 110 }, factorTenths: 10, appliesTo: ["t_csd"] }], refs);
    expect(issueFieldKey(cards, { path: "components.1.factorTenths", code: "bad_factor" })).toBe("m.factor");
  });
});
