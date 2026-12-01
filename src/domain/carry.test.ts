import { describe, expect, it } from "vitest";
import { carriedComponents, monthKey, pickScheme, resolveTargets } from "./carry";
import type { Component } from "./commission";

describe("resolveTargets: a month without its own targets uses the latest earlier ones, per line", () => {
  const rows = [
    { lineId: "a", year: 2026, month: 10, amount: 100 },
    { lineId: "a", year: 2026, month: 11, amount: 110 },
    { lineId: "b", year: 2026, month: 9, amount: 50 },
    { lineId: "c", year: 2027, month: 1, amount: 70 },
  ];

  it("carries November into December, and an older line from its own last month", () => {
    const dec = resolveTargets(rows, 2026, 12);
    expect(dec.get("a")).toEqual({ amount: 110, year: 2026, month: 11 });
    expect(dec.get("b")).toEqual({ amount: 50, year: 2026, month: 9 });
    expect(dec.has("c")).toBe(false);
  });

  it("a month's own target overrides the carried one", () => {
    const dec = resolveTargets([...rows, { lineId: "a", year: 2026, month: 12, amount: 130 }], 2026, 12);
    expect(dec.get("a")).toEqual({ amount: 130, year: 2026, month: 12 });
  });

  it("chains over several months (December, January, February all use November)", () => {
    const only = rows.filter((r) => r.lineId === "a");
    for (const [y, m] of [[2026, 12], [2027, 1], [2027, 2]] as const) expect(resolveTargets(only, y, m).get("a")?.amount).toBe(110);
  });

  it("a past month never sees a later month's targets", () => {
    expect(resolveTargets(rows, 2026, 10).get("a")).toEqual({ amount: 100, year: 2026, month: 10 });
    expect(resolveTargets(rows, 2026, 8).size).toBe(0);
  });

  it("B3: once the month has any row for the rep, only that month's rows count (an explicit 0 is a real 0)", () => {
    const dec = resolveTargets([...rows, { lineId: "a", year: 2026, month: 12, amount: 0 }], 2026, 12);
    expect(dec.get("a")).toEqual({ amount: 0, year: 2026, month: 12 });
    // b had a September row: not carried, because December has its own rows.
    expect(dec.has("b")).toBe(false);
    expect([...dec.keys()]).toEqual(["a"]);
  });

  it("B3: a month's own row for another line also stops the carry of every line", () => {
    const dec = resolveTargets([...rows, { lineId: "b", year: 2026, month: 12, amount: 40 }], 2026, 12);
    expect(dec.get("b")).toEqual({ amount: 40, year: 2026, month: 12 });
    expect(dec.has("a")).toBe(false);
  });

  it("B3: a carried 0 is carried as 0 (the earlier month's explicit zero)", () => {
    const dec = resolveTargets([{ lineId: "a", year: 2026, month: 11, amount: 0 }, { lineId: "b", year: 2026, month: 11, amount: 5 }], 2026, 12);
    expect(dec.get("a")).toEqual({ amount: 0, year: 2026, month: 11 });
    expect(dec.get("b")?.amount).toBe(5);
  });

  it("ignores rows of a line not in the given set (a line turned off)", () => {
    expect([...resolveTargets(rows, 2026, 12, new Set(["a"])).keys()]).toEqual(["a"]);
  });
});

describe("pickScheme: the scheme in force is the latest published one up to the month", () => {
  const rows = [
    { id: "s10", year: 2026, month: 10, published: true },
    { id: "s11", year: 2026, month: 11, published: true },
    { id: "s12", year: 2026, month: 12, published: false },
    { id: "s01", year: 2027, month: 1, published: true },
  ];
  it("December uses November's published scheme while December's is a draft", () => expect(pickScheme(rows, 2026, 12)?.id).toBe("s11"));
  it("a month's own published scheme wins", () => expect(pickScheme(rows, 2027, 1)?.id).toBe("s01"));
  it("publishing January never changes December or November", () => {
    expect(pickScheme(rows, 2026, 11)?.id).toBe("s11");
    expect(pickScheme(rows, 2026, 12)?.id).toBe("s11");
  });
  it("nothing before the first scheme", () => expect(pickScheme(rows, 2026, 9)).toBeNull());
  it("monthKey orders months", () => expect(monthKey(2026, 12) < monthKey(2027, 1)).toBe(true));
});

describe("carriedComponents: a carried scheme drops the bonuses of the month it came from", () => {
  const tier: Component = { id: "t", type: "tiered", label: "t", lineId: "a", tiers: [{ minPct: 100, pay: { kind: "fixed", amount: 1 } }] };
  const novBonus: Component = { id: "b", type: "bonus", label: "b", condition: { kind: "line_pct_at_least", lineId: "a", minPct: 90 }, amount: 5, startsOn: "2026-11-01", endsOn: "2026-11-30" };
  const longBonus: Component = { ...novBonus, id: "b2", startsOn: "2026-11-15", endsOn: "2026-12-10" };
  it("keeps tiers, rates, gates and a bonus whose window reaches into the month", () => {
    expect(carriedComponents([tier, novBonus, longBonus], 2026, 12).map((c) => c.id)).toEqual(["t", "b2"]);
  });
  it("keeps everything in the scheme's own month", () => {
    expect(carriedComponents([tier, novBonus], 2026, 11).map((c) => c.id)).toEqual(["t", "b"]);
  });
});
