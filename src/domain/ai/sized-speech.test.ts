import { describe, expect, it } from "vitest";
import { STANDARD_LINES } from "@/domain/lines";
import { vocabulary } from "./aliases";
import { parseSizedSpeech, type SizedLine } from "./sized-speech";
import { parseSpokenClose } from "./transcript";

const LINES: SizedLine[] = STANDARD_LINES.map((l) => ({ code: l.code, unit: l.unit, kind: l.kind, groupCode: l.groupCode, sizeMl: l.sizeMl }));
const OWNER = "مبيعات المشروبات ١٢٠ كرتون ، الأغذية ١٥ ، مقاس ٣٢٠ ٤٠ و١٨٥ ٢٠ و٢٥٠ ٦٠";
const values = (fields: { key: string; value: string }[]) => Object.fromEntries(fields.map((f) => [f.key, f.value]));

describe("the owner's dictation (reproduced failure)", () => {
  it("the line-label parser alone fills no size line from it", () => {
    const vocab = vocabulary(STANDARD_LINES.map((l) => ({ ...l, lineId: l.code })), {});
    const r = parseSpokenClose(OWNER, vocab);
    expect(r.fields.filter((f) => /can(185|250|320)/.test(f.key))).toEqual([]);
  });
  it("is read per size, food by its group, and the beverage total checks out", () => {
    const r = parseSizedSpeech(OWNER, LINES);
    expect(values(r.fields)).toEqual({ "line:can320": "40", "line:can185": "20", "line:can250": "60", "line:food": "15" });
    expect(r.checks).toEqual([]);
    expect(r.rest).not.toMatch(/\d/);
  });
});

describe("sizes are not quantities", () => {
  it("reads sizes with ml after them, in Western digits, in any order", () => {
    expect(values(parseSizedSpeech("250 مل 60 و 320 مل 40", LINES).fields)).toEqual({ "line:can250": "60", "line:can320": "40" });
    expect(values(parseSizedSpeech("حجم 185 30", LINES).fields)).toEqual({ "line:can185": "30" });
  });
  it("does not read a size from a plain quantity", () => {
    expect(parseSizedSpeech("المشروبات 185 كرتون", LINES).fields).toEqual([]);
    expect(parseSizedSpeech("بعت 250 و 40", LINES).fields).toEqual([]);
  });
  it("gives nothing for a size said twice with different quantities", () => {
    expect(parseSizedSpeech("مقاس 320 40 و320 45", LINES).fields).toEqual([]);
  });
  it("keeps the parts and reports a total that disagrees", () => {
    const r = parseSizedSpeech("المشروبات 130 ، مقاس 320 40 و185 20 و250 60", LINES);
    expect(values(r.fields)).toEqual({ "line:can320": "40", "line:can185": "20", "line:can250": "60" });
    expect(r.checks).toEqual([{ group: "beverage", stated: 130, parts: 120 }]);
    expect(r.fields.every((f) => f.confidence < 0.8)).toBe(true);
  });
  it("reports a group total that was not split into sizes", () => {
    expect(parseSizedSpeech("المشروبات 120", LINES).checks).toEqual([{ group: "beverage", stated: 120, parts: 0 }]);
  });
  it("leaves money and other words for the label parser", () => {
    const r = parseSizedSpeech("مقاس 250 60 نقدي 5000", LINES);
    expect(values(r.fields)).toEqual({ "line:can250": "60" });
    expect(r.rest).toBe("نقدي 5000");
  });
});

describe("a food line counted in money", () => {
  it("leaves the food figure to the label parser", () => {
    const lines = LINES.map((l) => (l.code === "food" ? { ...l, unit: "value" as const } : l));
    const r = parseSizedSpeech(OWNER, lines);
    expect(values(r.fields)).toEqual({ "line:can320": "40", "line:can185": "20", "line:can250": "60" });
    expect(r.checks).toEqual([]);
    expect(r.rest).toContain("15");
  });
});
