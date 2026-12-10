import { describe, expect, it } from "vitest";
import { teamCategories } from "./team";

// Plan 4 D2: the admin overview's category rows.

describe("teamCategories", () => {
  it("sums the reps who hold a target on the category; status from the sums", () => {
    const rows = teamCategories(
      [
        { groups: [{ groupCode: "beverage", target: 1000, achieved: 400, expected: 500 }, { groupCode: "food", target: 0, achieved: 50, expected: 0 }] },
        { groups: [{ groupCode: "beverage", target: 500, achieved: 300, expected: 250 }] },
      ],
      10,
    );
    // food: nobody holds a target, no row.
    expect(rows).toEqual([{ groupCode: "beverage", reps: 2, target: 1500, achieved: 700, expected: 750, pct: 46, status: "slightly_behind" }]);
  });
  it("on pace when achieved reaches expected; behind beyond behindPct of the target", () => {
    expect(teamCategories([{ groups: [{ groupCode: "b", target: 100, achieved: 50, expected: 50 }] }], 10)[0]!.status).toBe("ahead");
    expect(teamCategories([{ groups: [{ groupCode: "b", target: 100, achieved: 39, expected: 50 }] }], 10)[0]!.status).toBe("behind");
    expect(teamCategories([{ groups: [{ groupCode: "b", target: 100, achieved: 40, expected: 50 }] }], 10)[0]!.status).toBe("slightly_behind");
  });
  it("no reps or no categories: no rows", () => {
    expect(teamCategories([], 10)).toEqual([]);
    expect(teamCategories([{ groups: [] }], 10)).toEqual([]);
  });
});
