// Plan 4 E2: spoken day summaries in Gulf and Egyptian Arabic (and some English) read end to end
// without a model, against the standard lines. Each row: what was said, the fields read (a value
// ending in `?` is below the review threshold, so the rep must check it), the keys heard unclearly
// (a fraction, a half on cases, a range, two different numbers: never guessed, the rep enters
// them) and how many numbers or labels were left over for the model.
import { describe, expect, it } from "vitest";
import { STANDARD_LINES } from "@/domain/lines";
import { vocabulary } from "./aliases";
import { LOW_CONFIDENCE } from "./draft";
import { readSpokenClose } from "./spoken-close";

const LINES = STANDARD_LINES.map((l) => ({ code: l.code, unit: l.unit, kind: l.kind, groupCode: l.groupCode, sizeMl: l.sizeMl }));
const VOCAB = vocabulary(STANDARD_LINES.map((l) => ({ ...l, lineId: l.code })), {});

type Row = [said: string, fields: Record<string, string>, unclear: string[], leftOver: number];

function read(said: string) {
  const r = readSpokenClose(said, LINES, VOCAB);
  return {
    fields: Object.fromEntries(r.fields.map((f) => [f.key.replace(/^line:/, ""), f.value + (f.confidence < LOW_CONFIDENCE ? "?" : "")])),
    unclear: r.unclear.map((k) => k.replace(/^line:/, "")).sort(),
    leftOver: r.unassigned,
    checks: r.checks,
  };
}

describe("sizes and quantities said back to back, in words or digits", () => {
  it.each<Row>([
    ["كينزا ميتين وخمسين مل ستين كرتونة", { can250: "60" }, [], 0],
    ["كينزا ميتين وخمسين ستين كرتونة", { can250: "60" }, [], 0],
    ["مقاس تلتمية وعشرين أربعين", { can320: "40" }, [], 0],
    ["مقاس مية وخمسة وتمانين عشرين", { can185: "20" }, [], 0],
    ["مقاس ميتين وخمسين ستين مقاس تلتمية وعشرين أربعين مقاس مية وخمسة وتمانين عشرين", { can250: "60", can320: "40", can185: "20" }, [], 0],
    ["ميتين وخمسين مل ستين كرتون وتلتمية وعشرين مل أربعين كرتون", { can250: "60", can320: "40" }, [], 0],
    ["ميتين وخمسين مل ستين كرتون و تلتمية وعشرين مل أربعين كرتون", { can250: "60", can320: "40" }, [], 0],
    ["كينزا مية وخمسة وتمانين مل عشرة كراتين", { can185: "10" }, [], 0],
    ["كينزا مية وخمسة وتمانين مل عشر كراتين", { can185: "10" }, [], 0],
    ["مقاس ميتين وخمسين خمستاشر", { can250: "15" }, [], 0],
    ["مقاس ميتين وخمسين خمسطعش", { can250: "15" }, [], 0],
    ["مقاس تلتمية وعشرين اتناشر كرتون", { can320: "12" }, [], 0],
    ["مقاس تلتمية وعشرين اثنعش كرتون", { can320: "12" }, [], 0],
    ["مقاس ٢٥٠ عشرين و٣٢٠ تلاتين", { can250: "20", can320: "30" }, [], 0],
    ["مقاس 185 تلاتين و 250 خمسين و 320 سبعين", { can185: "30", can250: "50", can320: "70" }, [], 0],
    ["two hundred fifty ml sixty cases", { can250: "60" }, [], 0],
    ["size three twenty forty", {}, [], 1],
    ["size two fifty sixty", {}, [], 1],
    ["مقاس ستين وتلتمية وعشرين مل أربعين", { can320: "40" }, [], 1],
    ["نقدي ألف وميتين وخمسين مل", { cashSales: "1250?" }, [], 0],
  ])("%s", (said, fields, unclear, leftOver) => {
    expect(read(said)).toEqual({ fields, unclear, leftOver, checks: [] });
  });
});

describe("Gulf and Egyptian number words", () => {
  it.each<Row>([
    ["الأغذية خمستاشر", { food: "15" }, [], 0],
    ["الاغذيه خمسطعش كرتون", { food: "15" }, [], 0],
    ["أغذية عشرين كرتونة", { food: "20" }, [], 0],
    ["نقدي تلت تلاف", { cashSales: "3000" }, [], 0],
    ["نقدي تلاتلاف وخمسمية", { cashSales: "3500" }, [], 0],
    ["نقدي خمستلاف وميتين وخمسين", { cashSales: "5250" }, [], 0],
    ["تحصيل خمستلاف", { collections: "5000" }, [], 0],
    ["تحصيل عشرتلاف", { collections: "10000" }, [], 0],
    ["اجل الفين وميتين", { creditSales: "2200" }, [], 0],
    ["آجل ألفين وتلتمية وخمسة وأربعين", { creditSales: "2345" }, [], 0],
    ["المصاريف مية وخمسين", { expenses: "150" }, [], 0],
    ["مصاريف ميتين", { expenses: "200" }, [], 0],
    ["نقدي خمسة وعشرين ألف", { cashSales: "25000" }, [], 0],
    ["نقدي مية وخمسين ألف", { cashSales: "150000" }, [], 0],
    ["نقدي حداشر ألف", { cashSales: "11000" }, [], 0],
    ["كاش اتناشر ألف وخمسمية", { cashSales: "12500" }, [], 0],
    ["شبكة تلاتين ألف", { collectedPos: "30000" }, [], 0],
    ["تحويل ألف وميتين", { collectedTransfer: "1200" }, [], 0],
    ["نقدي ٢٥ ألف", { cashSales: "25000" }, [], 0],
    ["نقدي 25,000", { cashSales: "25000" }, [], 0],
  ])("%s", (said, fields, unclear, leftOver) => {
    expect(read(said)).toEqual({ fields, unclear, leftOver, checks: [] });
  });
});

describe("fractions, halves, ranges and doubts go to the rep, never guessed", () => {
  it.each<Row>([
    ["مقاس ميتين وخمسين عشرة ونص", {}, ["can250"], 0],
    ["مقاس ميتين وخمسين نص كرتونة", {}, ["can250"], 0],
    ["كينزا ميتين وخمسين مل نص كرتونة", {}, ["can250"], 0],
    ["مقاس تلتمية وعشرين عشرين ونص", {}, ["can320"], 0],
    ["مقاس 250 عشرة ونص", {}, ["can250"], 0],
    ["مقاس 320 ربع كرتونة", {}, ["can320"], 0],
    ["نقدي ألف ونص", {}, ["cashSales"], 1],
    ["كاش تلاتين ألف ونص", {}, ["cashSales"], 1],
    ["نقدي مية ونص", {}, ["cashSales"], 1],
    ["تحصيل ألفين وربع", {}, ["collections"], 1],
    ["مصاريف تلت مية", {}, ["expenses"], 1],
    ["نقدي نص مليون", {}, ["cashSales"], 1],
    ["أغذية عشرة ونص", {}, ["food"], 1],
    ["نقدي خمسة عشرين ألف", {}, ["cashSales"], 1],
    ["مقاس ميتين وخمسين عشرين تلاتين", {}, ["can250"], 0],
    ["مقاس ميتين ستين", {}, [], 1],
    ["مقاس مية وخمسة عشرين", {}, [], 1],
    ["نقدي عشرين تلاتين ألف", {}, ["cashSales"], 1],
    ["مقاس 320 40 و320 45", {}, ["can320"], 0],
    ["نقدي ألف لا ألفين", {}, ["cashSales"], 2],
  ])("%s", (said, fields, unclear, leftOver) => {
    expect(read(said)).toEqual({ fields, unclear, leftOver, checks: [] });
  });
});

describe("mixed summaries and stock", () => {
  it.each<Row>([
    ["نقدي حوالي ألفين", { cashSales: "2000?" }, [], 0],
    ["مقاس ٢٥٠ ٦٠ نقدي خمسة آلاف تحصيل تلتلاف", { can250: "60", cashSales: "5000", collections: "3000" }, [], 0],
    ["مرتجع خمسة كراتين", { returned: "5" }, [], 0],
    ["محمل مية كرتونة مباع تسعين مرتجع عشرة", { loaded: "100", sold: "90", returned: "10" }, [], 0],
    ["نقدي تمنتلاف وتلتمية", { cashSales: "8300" }, [], 0],
    ["نقدي تسعتلاف", { cashSales: "9000" }, [], 0],
    ["بيع نقدي سبعة آلاف وخمسمية وعشرين", { cashSales: "7520" }, [], 0],
    ["نقدي ميتين وخمسين ستين", { cashSales: "250?" }, [], 1],
    ["مقاس ميتين وخمسين مية وعشرين", { can250: "120" }, [], 0],
    ["مقاس مية وخمسة وتمانين ميتين", {}, ["can185"], 0],
  ])("%s", (said, fields, unclear, leftOver) => {
    expect(read(said)).toEqual({ fields, unclear, leftOver, checks: [] });
  });
});

describe("a category total with its sizes", () => {
  it("agrees: the sizes are read and nothing is checked", () => {
    expect(read("المشروبات مية وعشرين ، مقاس ميتين وخمسين ستين ، مقاس تلتمية وعشرين أربعين ، مقاس مية وخمسة وتمانين عشرين")).toEqual({
      fields: { can250: "60", can320: "40", can185: "20" },
      unclear: [],
      leftOver: 0,
      checks: [],
    });
  });
  it("disagrees: the sizes are kept below the threshold and the total is reported", () => {
    expect(read("المشروبات مية وتلاتين مقاس ميتين وخمسين ستين مقاس تلتمية وعشرين أربعين مقاس مية وخمسة وتمانين عشرين")).toEqual({
      fields: { can250: "60?", can320: "40?", can185: "20?" },
      unclear: [],
      leftOver: 0,
      checks: [{ group: "beverage", stated: 130, parts: 120 }],
    });
  });
});
