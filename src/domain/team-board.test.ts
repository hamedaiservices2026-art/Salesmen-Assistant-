import { describe, expect, it } from "vitest";
import { boardEntries, boardOrder, boardSummary, type BoardLine } from "./team-board";

// November 2026 sample: 26 selling days, today 14 Nov: 11 elapsed, 15 left including today.
const COUNTS = { total: 26, elapsed: 11, left: 15 };

const line = (o: Partial<BoardLine> & { lineId: string }): BoardLine => ({
  unit: "cases",
  kind: "sales",
  groupCode: null,
  sumOfGroup: null,
  target: 0,
  achieved: 0,
  today: null,
  ...o,
});

describe("boardEntries", () => {
  it("one entry per line without a category: month achieved vs expected, and today's need from what was left this morning", () => {
    const [bev, coll] = boardEntries(
      [line({ lineId: "bev", target: 3000, achieved: 1140 }), line({ lineId: "coll", unit: "value", kind: "collection", target: 45_000_000, achieved: 18_900_000 })],
      COUNTS,
      10,
    );
    // expected = round(3000 * 11 / 26) = 1269; need today = ceil((3000 - 1140) / 15) = 124
    expect(bev).toEqual({ key: "bev", lineId: "bev", groupCode: null, unit: "cases", target: 3000, achieved: 1140, expected: 1269, pct: 38, status: "slightly_behind", today: null, needToday: 124 });
    expect(coll).toMatchObject({ key: "coll", unit: "value", target: 45_000_000, needToday: 1_740_000 });
  });

  it("a closed day keeps the same need (worked out from before today's sales) and shows today's amount", () => {
    const [bev] = boardEntries([line({ lineId: "bev", target: 3000, achieved: 1140 + 130, today: 130 })], COUNTS, 10);
    expect(bev).toMatchObject({ today: 130, needToday: 124, achieved: 1270 });
  });

  it("a category is one entry: the sum of its sizes, never counting its total line again", () => {
    const lines = [
      line({ lineId: "k185", groupCode: "beverage", target: 100, achieved: 40, today: 4 }),
      line({ lineId: "k250", groupCode: "beverage", target: 200, achieved: 60, today: 6 }),
      line({ lineId: "kinza", groupCode: "beverage", sumOfGroup: "beverage", target: 300, achieved: 100, today: 10 }),
      line({ lineId: "food", unit: "value", target: 1000, achieved: 500 }),
    ];
    const out = boardEntries(lines, COUNTS, 10);
    expect(out.map((e) => e.key)).toEqual(["group:beverage", "food"]);
    expect(out[0]).toMatchObject({ groupCode: "beverage", lineId: null, target: 300, achieved: 100, today: 10, needToday: Math.ceil((300 - 90) / 15) });
  });

  it("a category in mixed units is shown line by line; coverage lines are left out", () => {
    const out = boardEntries(
      [
        line({ lineId: "a", groupCode: "mix", unit: "cases", target: 10 }),
        line({ lineId: "b", groupCode: "mix", unit: "value", target: 10 }),
        line({ lineId: "cov", kind: "coverage", target: 50, achieved: 20 }),
      ],
      COUNTS,
      10,
    );
    expect(out.map((e) => e.key)).toEqual(["a", "b"]);
  });

  it("no target: no need, no pct, no NaN; no selling day left: no need", () => {
    const [e] = boardEntries([line({ lineId: "bev", achieved: 5, today: 5 })], COUNTS, 10);
    expect(e).toMatchObject({ target: 0, expected: 0, pct: null, status: "no_target", needToday: null });
    const [late] = boardEntries([line({ lineId: "bev", target: 100, achieved: 5 })], { total: 26, elapsed: 26, left: 0 }, 10);
    expect(late!.needToday).toBeNull();
  });

  it("today above what was left gives a need of 0, never negative", () => {
    const [e] = boardEntries([line({ lineId: "bev", target: 100, achieved: 150, today: 20 })], COUNTS, 10);
    expect(e!.needToday).toBe(0);
  });
});

describe("boardOrder and boardSummary", () => {
  const reps = [
    { repId: "z", name: "Zaid", closedToday: true },
    { repId: "b", name: "Badr", closedToday: false },
    { repId: "a", name: "Adel", closedToday: true },
    { repId: "c", name: "Ali", closedToday: false },
  ];
  it("not closed first, then by name", () => {
    expect(boardOrder(reps).map((r) => r.repId)).toEqual(["c", "b", "a", "z"]);
  });
  it("counts who closed today", () => {
    expect(boardSummary(reps)).toEqual({ total: 4, closed: 2, notClosed: 2 });
    expect(boardSummary([])).toEqual({ total: 0, closed: 0, notClosed: 0 });
  });
});
