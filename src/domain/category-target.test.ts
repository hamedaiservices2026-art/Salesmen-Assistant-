import { describe, expect, it } from "vitest";
import { evaluateScheme } from "./commission/evaluate";
import { metricOf } from "./commission/groups";
import { inputAtFullTarget, nearestWin, projectInput } from "./commission/project";
import type { Component, Scheme, SchemeInput } from "./commission/types";
import { resolveTargets } from "./carry";
import { groupTotals } from "./lines";
import { statementSections } from "./statement";
import { boardEntries, type BoardLine } from "./team-board";
import { validateTargetRows, type ImportLookup } from "./import/rows";

// Plan 4 B2: a category's own target, set apart from the sum of its sizes' targets. Every consumer
// reads it when set (a 0 included) and keeps today's sum when not.

const input = (groupTargets?: Record<string, number>): SchemeInput => ({
  lines: {
    c185: { target: 200, achieved: 90 },
    c250: { target: 600, achieved: 300 },
    c320: { target: 200, achieved: 110 },
    food: { target: 100, achieved: 10 },
  },
  focus: {},
  groups: { beverage: ["c185", "c250", "c320"], food: ["food"] },
  ...(groupTargets ? { groupTargets } : {}),
});

const tiers: Component = {
  id: "c_bev",
  type: "tiered",
  label: "شرائح المشروبات",
  lineId: "group:beverage",
  tiers: [
    { minPct: 50, pay: { kind: "fixed", amount: 100_000 } },
    { minPct: 80, pay: { kind: "fixed", amount: 300_000 } },
  ],
};
const scheme: Scheme = { id: "s", name: "s", components: [tiers] };

describe("metricOf with a category target", () => {
  it("no category target: the sum of the sizes (unchanged)", () => {
    expect(metricOf(input(), "group:beverage")).toEqual({ target: 1000, achieved: 500 });
  });
  it("a category target replaces the sum; achieved stays the sum of the sizes", () => {
    expect(metricOf(input({ beverage: 625 }), "group:beverage")).toEqual({ target: 625, achieved: 500 });
  });
  it("a category target of 0 is a real zero (no percent, no tier)", () => {
    expect(metricOf(input({ beverage: 0 }), "group:beverage")).toEqual({ target: 0, achieved: 500 });
    const r = evaluateScheme(scheme, input({ beverage: 0 }));
    expect(r.total).toBe(0);
    expect(r.results[0]!.reason).toBe("no_target");
  });
  it("another category's target does not touch this one; a plain line id never reads it", () => {
    expect(metricOf(input({ food: 5 }), "group:beverage")).toEqual({ target: 1000, achieved: 500 });
    expect(metricOf(input({ food: 5 }), "food")).toEqual({ target: 100, achieved: 10 });
  });
  it("a value that is not a whole number is ignored (the sum is used)", () => {
    expect(metricOf(input({ beverage: 1.5 }), "group:beverage").target).toBe(1000);
  });
});

describe("commission uses the category target", () => {
  it("50% of the sum pays the first tier; 80% of a lower category target pays the second", () => {
    expect(evaluateScheme(scheme, input()).total).toBe(100_000);
    expect(evaluateScheme(scheme, input({ beverage: 625 })).total).toBe(300_000);
  });
  it("projection keeps the category target and projects the sizes", () => {
    const p = projectInput(input({ beverage: 1200 }), { total: 20, elapsed: 10 });
    expect(p.groupTargets).toEqual({ beverage: 1200 });
    expect(metricOf(p, "group:beverage")).toEqual({ target: 1200, achieved: 1000 });
    expect(evaluateScheme(scheme, p).total).toBe(300_000);
  });
  it("at full target: sizes at their targets, the category measured against its own target", () => {
    const full = inputAtFullTarget(scheme, input({ beverage: 2000 }));
    expect(metricOf(full, "group:beverage")).toEqual({ target: 2000, achieved: 1000 });
    expect(evaluateScheme(scheme, full).total).toBe(100_000);
  });
  it("nearest win measures the gap against the category target", () => {
    const win = nearestWin(scheme, input({ beverage: 2000 }));
    // 50% of 2000 = 1000 needed, 500 achieved.
    expect(win).toMatchObject({ componentId: "c_bev", lineId: "group:beverage", gap: 500, gain: 100_000 });
  });
  it("no category target: the input carries no groupTargets key (old data, same result)", () => {
    expect(projectInput(input(), { total: 20, elapsed: 10 })).not.toHaveProperty("groupTargets");
  });
});

describe("groupTotals with category targets", () => {
  const lines = [
    { lineId: "a", unit: "cases" as const, groupCode: "beverage" },
    { lineId: "b", unit: "cases" as const, groupCode: "beverage" },
    { lineId: "f", unit: "value" as const, groupCode: "food" },
  ];
  const amounts = new Map([["a", 5], ["b", 7], ["f", 100]]);
  const targets = new Map([["a", 10], ["b", 20], ["f", 300]]);
  it("unchanged without one: target = the sum, targetSet false", () => {
    expect(groupTotals(lines, amounts, targets)).toEqual([
      { groupCode: "beverage", unit: "cases", lineIds: ["a", "b"], total: 12, target: 30, targetSum: 30, targetSet: false },
      { groupCode: "food", unit: "value", lineIds: ["f"], total: 100, target: 300, targetSum: 300, targetSet: false },
    ]);
  });
  it("with one (a map or a record, a 0 included), target is that one and the sum is kept apart", () => {
    const [bev, food] = groupTotals(lines, amounts, targets, { beverage: 45, food: 0 });
    expect(bev).toMatchObject({ target: 45, targetSum: 30, targetSet: true });
    expect(food).toMatchObject({ target: 0, targetSum: 300, targetSet: true });
    expect(groupTotals(lines, amounts, targets, new Map([["beverage", 45]]))[0]).toMatchObject({ target: 45, targetSet: true });
  });
  it("a negative or broken value is ignored", () => {
    expect(groupTotals(lines, amounts, targets, { beverage: -1 })[0]).toMatchObject({ target: 30, targetSet: false });
  });
});

describe("carry-forward of a category target (resolved with the line targets)", () => {
  const rows = [
    { lineId: "c185", year: 2026, month: 11, amount: 200 },
    { lineId: "group:beverage", year: 2026, month: 11, amount: 900 },
  ];
  it("a month without its own rows carries the category target too", () => {
    expect(resolveTargets(rows, 2026, 12).get("group:beverage")).toEqual({ amount: 900, year: 2026, month: 11 });
  });
  it("once the month has a line row of its own, the earlier category target is not carried", () => {
    const dec = resolveTargets([...rows, { lineId: "c185", year: 2026, month: 12, amount: 210 }], 2026, 12);
    expect(dec.has("group:beverage")).toBe(false);
    expect(dec.get("c185")?.amount).toBe(210);
  });
  it("a December category target alone marks December entered (B3): November's lines are not carried", () => {
    const dec = resolveTargets([...rows, { lineId: "group:beverage", year: 2026, month: 12, amount: 0 }], 2026, 12);
    expect([...dec.keys()]).toEqual(["group:beverage"]);
    expect(dec.get("group:beverage")?.amount).toBe(0);
  });
});

describe("statement and team board", () => {
  const lines = [
    { lineId: "c185", unit: "cases" as const, kind: "sales" as const, groupCode: "beverage", sumOfGroup: null },
    { lineId: "c250", unit: "cases" as const, kind: "sales" as const, groupCode: "beverage", sumOfGroup: null },
  ];
  const targets = new Map([["c185", 100], ["c250", 300]]);
  const achieved = new Map([["c185", 50], ["c250", 150]]);
  it("statement subtotal: the category target with the sum beside it", () => {
    expect(statementSections(lines, targets, achieved)[0]!.subtotal).toEqual({ unit: "cases", target: 400, achieved: 200, pct: 50, targetSum: 400, targetSet: false });
    expect(statementSections(lines, targets, achieved, new Map([["beverage", 250]]))[0]!.subtotal).toEqual({ unit: "cases", target: 250, achieved: 200, pct: 80, targetSum: 400, targetSet: true });
  });
  it("team board: the category entry's pace uses the category target", () => {
    const board: BoardLine[] = lines.map((l) => ({ ...l, target: targets.get(l.lineId)!, achieved: achieved.get(l.lineId)!, today: null }));
    const counts = { total: 20, elapsed: 10, left: 10 };
    expect(boardEntries(board, counts, 10)[0]).toMatchObject({ key: "group:beverage", target: 400, expected: 200, status: "ahead" });
    expect(boardEntries(board, counts, 10, { beverage: 800 })[0]).toMatchObject({ key: "group:beverage", target: 800, expected: 400, status: "behind", pct: 25 });
  });
});

describe("Excel targets file: a category row", () => {
  const lookup: ImportLookup = {
    reps: new Map([["ahmed", "u1"]]),
    lines: new Map([["c185", { id: "co-c185", unit: "cases", kind: "sales" }]]),
    groups: new Map([["beverage", "cases"]]),
  };
  const row = (line: string, amount: unknown = 900) => ({ row: 2, cells: { login: "ahmed", year: 2026, month: 12, line, amount } });
  it("group:<code> becomes an op on that category in its unit", () => {
    expect(validateTargetRows([row("group:beverage"), row("GROUP:Beverage ", 0)].map((r, i) => ({ ...r, row: i + 2 })), lookup).ops).toEqual([
      { userId: "u1", lineId: "group:beverage", year: 2026, month: 12, amount: 900 },
    ]);
  });
  it("the same category twice is a duplicate; an unknown category is an unknown line", () => {
    const twice = validateTargetRows([row("group:beverage"), { ...row("group:beverage"), row: 3 }], lookup);
    expect(twice.errors).toEqual([{ row: 3, code: "duplicate" }]);
    expect(validateTargetRows([row("group:food")], lookup).errors).toEqual([{ row: 2, column: "line", code: "unknown_line" }]);
    expect(validateTargetRows([row("group:")], lookup).errors).toEqual([{ row: 2, column: "line", code: "unknown_line" }]);
    expect(validateTargetRows([row("group:beverage")], { ...lookup, groups: undefined }).errors).toEqual([{ row: 2, column: "line", code: "unknown_line" }]);
  });
});
