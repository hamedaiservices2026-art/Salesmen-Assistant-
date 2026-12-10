import { describe, expect, it } from "vitest";
import { dayStatuses, pctOfTarget, safeCellText, statementSections } from "./statement";

describe("dayStatuses", () => {
  const dates = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];
  const selling = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"];

  it("a past month: closed, open (admin draft), missing and off days, counted", () => {
    const closes = new Map([
      ["2026-11-02", "confirmed" as const],
      ["2026-11-03", "draft" as const],
      ["2026-11-05", "confirmed" as const],
    ]);
    const r = dayStatuses({ dates, selling, closes, today: "2026-12-01", firstClose: "2026-11-02" });
    expect(r.rows.map((d) => d.status)).toEqual(["before", "closed", "open", "missing", "closed", "off"]);
    expect(r.counts).toEqual({ selling: 5, closed: 2, open: 1, missing: 1 });
  });

  it("the current month stops at today; today without a close is not missing yet", () => {
    const closes = new Map([["2026-11-01", "confirmed" as const]]);
    const r = dayStatuses({ dates, selling, closes, today: "2026-11-03", firstClose: "2026-11-01" });
    expect(r.rows.map((d) => [d.date, d.status])).toEqual([
      ["2026-11-01", "closed"],
      ["2026-11-02", "missing"],
      ["2026-11-03", "today"],
    ]);
    expect(r.counts).toEqual({ selling: 5, closed: 1, open: 0, missing: 1 });
  });

  it("a past month's last day without a close is missing, never today", () => {
    const closes = new Map([["2026-11-01", "confirmed" as const]]);
    const r = dayStatuses({ dates: dates.slice(0, 5), selling, closes, today: "2026-12-01", firstClose: "2026-11-01" });
    expect(r.rows.at(-1)).toEqual({ date: "2026-11-05", status: "missing", selling: true });
    expect(r.counts.missing).toBe(4);
  });

  it("a rep without any confirmed close has no missing days", () => {
    const r = dayStatuses({ dates, selling, closes: new Map(), today: "2026-12-01", firstClose: null });
    expect(r.counts.missing).toBe(0);
    expect(r.rows.every((d) => d.status === "before" || d.status === "off")).toBe(true);
  });

  it("a close on a non-selling day still counts as closed", () => {
    const closes = new Map([["2026-11-06", "confirmed" as const]]);
    const r = dayStatuses({ dates, selling, closes, today: "2026-12-01", firstClose: "2026-11-06" });
    expect(r.rows.at(-1)).toEqual({ date: "2026-11-06", status: "closed", selling: false });
    expect(r.counts.closed).toBe(1);
  });
});

describe("pctOfTarget", () => {
  it("floors, and is null without a target", () => {
    expect(pctOfTarget(2, 3)).toBe(66);
    expect(pctOfTarget(5, 0)).toBeNull();
    expect(pctOfTarget(3000, 3000)).toBe(100);
  });
});

describe("statementSections", () => {
  const lines = [
    { lineId: "kinza", unit: "cases" as const, kind: "sales" as const, groupCode: null, sumOfGroup: "beverage" },
    { lineId: "c185", unit: "cases" as const, kind: "sales" as const, groupCode: "beverage", sumOfGroup: null },
    { lineId: "c250", unit: "cases" as const, kind: "sales" as const, groupCode: "beverage", sumOfGroup: null },
    { lineId: "food", unit: "cases" as const, kind: "sales" as const, groupCode: "food", sumOfGroup: null },
    { lineId: "coll", unit: "value" as const, kind: "collection" as const, groupCode: null, sumOfGroup: null },
  ];
  const targets = new Map([["kinza", 1000], ["c185", 200], ["c250", 500], ["food", 0], ["coll", 100]]);
  const achieved = new Map([["kinza", 90], ["c185", 40], ["c250", 50], ["food", 7], ["coll", 50]]);

  it("groups lines by category with subtotals; the total line sits in its category; others last", () => {
    const s = statementSections(lines, targets, achieved);
    expect(s.map((x) => x.groupCode)).toEqual(["beverage", "food", null]);
    const bev = s[0]!;
    expect(bev.lines.map((l) => l.lineId)).toEqual(["c185", "c250", "kinza"]);
    expect(bev.lines.map((l) => l.pct)).toEqual([20, 10, 9]);
    expect(bev.subtotal).toEqual({ unit: "cases", target: 700, targetSum: 700, targetSet: false, achieved: 90, pct: 12 });
    expect(s[1]!.subtotal).toEqual({ unit: "cases", target: 0, targetSum: 0, targetSet: false, achieved: 7, pct: null });
    expect(s[2]!.subtotal).toBeNull();
    expect(s[2]!.lines.map((l) => l.lineId)).toEqual(["coll"]);
  });

  it("a total line whose category has no parts is an ordinary line", () => {
    const s = statementSections([lines[0]!, lines[4]!], targets, achieved);
    expect(s).toHaveLength(1);
    expect(s[0]!.lines.map((l) => l.lineId)).toEqual(["kinza", "coll"]);
  });
});

describe("safeCellText", () => {
  it("neutralises text a spreadsheet would read as a formula", () => {
    for (const v of ["=1+1", "+966", "-2", "@SUM(A1)", "\tx", "\rx"]) expect(safeCellText(v)).toBe(`'${v}`);
    expect(safeCellText("أحمد")).toBe("أحمد");
    expect(safeCellText("")).toBe("");
  });
});
