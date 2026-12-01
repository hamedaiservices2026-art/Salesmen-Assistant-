import { describe, expect, it } from "vitest";
import type { DraftReport, MatchedRow } from "./report-rows";
import { postedUnmatched, UNMATCHED_NAME_MAX, UNMATCHED_PER_CLOSE, unmatchedKey, unmatchedNames } from "./unmatched";

const row = (name: string, over: Partial<MatchedRow> = {}): MatchedRow => ({ name, qty: 3, unit: "carton", value: 1000, confidence: 0.95, lineCode: null, matchedBy: null, ...over });
const report = (rows: MatchedRow[]): DraftReport => ({ rows, footer: { totalQty: null, totalValue: null }, photos: 1 });

describe("unmatchedNames: the item names the reader could not place, names only", () => {
  it("rows left unmatched, skipped by the rep, or placed by the rep; never the matched ones", () => {
    const names = unmatchedNames(
      report([
        row("كينزا كولا 250مل", { lineCode: "can250", matchedBy: "size" }),
        row("شيبسي ملح"),
        row("مياه نوفا 330", { skipped: true }),
        row("تونة ريو", { lineCode: "food", matchedBy: "rep" }),
        row("كينزا ليمون", { lineCode: "can320", matchedBy: "pattern" }),
      ]),
    );
    expect(names).toEqual(["شيبسي ملح", "مياه نوفا 330", "تونة ريو"]);
  });

  it("one name once (same key), cleaned, capped in length and in count", () => {
    expect(unmatchedNames(report([row("شيبسي  ملح"), row("شيبسي ملح‏"), row(" شيبسي-ملح ")]))).toEqual(["شيبسي ملح"]);
    const long = "س".repeat(200);
    expect(Array.from(unmatchedNames(report([row(long)]))[0]!).length).toBe(UNMATCHED_NAME_MAX);
    const many = Array.from({ length: 60 }, (_, i) => row(`صنف ${i}`));
    expect(unmatchedNames(report(many))).toHaveLength(UNMATCHED_PER_CLOSE);
  });

  it("no report, or a name with nothing readable: nothing", () => {
    expect(unmatchedNames(undefined)).toEqual([]);
    expect(unmatchedNames(report([row("  "), row("<>")]))).toEqual([]);
  });

  it("the key ignores spacing and punctuation like the matcher", () => {
    expect(unmatchedKey("شيبسي - ملح")).toBe(unmatchedKey("شيبسي ملح"));
  });
});

describe("postedUnmatched: what the close form sent is not trusted", () => {
  it("keeps strings only, cleaned and each once, capped", () => {
    expect(postedUnmatched(["شيبسي ملح", 5, null, "شيبسي ملح ", "<b>x</b> تونة"])).toEqual(["شيبسي ملح", "b x /b تونة"]);
    expect(postedUnmatched(Array.from({ length: 100 }, (_, i) => `صنف ${i}`))).toHaveLength(UNMATCHED_PER_CLOSE);
  });
});
