import { describe, expect, it } from "vitest";
import { isOptionalLine, parseCloseForm, zeroEmptiedLines } from "./parse-form";

const lines = [
  { lineId: "bev", unit: "cases" as const },
  { lineId: "food", unit: "value" as const },
  { lineId: "coll", unit: "value" as const },
];
const focus = [{ id: "cola", unit: "cases" as const }];

function data(entries: Record<string, string>): FormData {
  const f = new FormData();
  f.set("date", "2026-11-14");
  f.set("cashSales", "14800");
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
}
const good = { "line.bev": "١٣٠", "line.food": "8,250.50", "line.coll": "19000" };

describe("parseCloseForm", () => {
  it("parses Arabic digits, separators and decimals into integers", () => {
    const r = parseCloseForm(data(good), lines, focus);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.form.lines).toEqual({ bev: 130, food: 825050, coll: 1900000 });
  });

  it("a decimal comma is invalid, never read as a bigger number", () => {
    const r = parseCloseForm(data({ ...good, "line.food": "8250,50" }), lines, focus);
    expect(r).toEqual({ ok: false, errors: { "line.food": "invalid" } });
  });

  it("an empty line field is required", () => {
    const r = parseCloseForm(data({ ...good, "line.bev": "" }), lines, focus);
    expect(r).toEqual({ ok: false, errors: { "line.bev": "required" } });
  });

  it("an unparsable line field is invalid, never saved as 0", () => {
    const r = parseCloseForm(data({ ...good, "line.bev": "abc" }), lines, focus);
    expect(r).toEqual({ ok: false, errors: { "line.bev": "invalid" } });
  });

  it("empty optional fields become 0", () => {
    const r = parseCloseForm(data(good), lines, focus);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.form.expenses).toBe(0);
      expect(r.form.creditSales).toBe(0);
      expect(r.form.loaded).toBe(0);
      expect(r.form.focus).toEqual({ cola: 0 });
      expect(r.form.returns).toEqual([]);
    }
  });

  it("an unparsable optional field is invalid", () => {
    const r = parseCloseForm(data({ ...good, expenses: "x1" }), lines, focus);
    expect(r).toEqual({ ok: false, errors: { expenses: "invalid" } });
  });

  it("parses return rows, skips blank ones, requires a quantity", () => {
    const f = data(good);
    f.set("ret.0.description", "عصير");
    f.set("ret.0.quantity", "3");
    f.set("ret.0.reason", "expired");
    f.set("ret.1.description", "");
    f.set("ret.1.quantity", "");
    f.set("ret.1.reason", "other");
    f.set("ret.2.description", "علب");
    f.set("ret.2.quantity", "");
    f.set("ret.2.reason", "damaged");
    const r = parseCloseForm(f, lines, focus);
    expect(r).toEqual({ ok: false, errors: { "ret.2.quantity": "required" } });
    f.set("ret.2.quantity", "٢");
    const ok = parseCloseForm(f, lines, focus);
    expect(ok.ok && ok.form.returns).toEqual([
      { description: "عصير", quantity: 3, reason: "expired" },
      { description: "علب", quantity: 2, reason: "damaged" },
    ]);
  });

  it("reads return photos as comma-separated file ids (Task 8)", () => {
    const a = "0123456789abcdef0123456789abcdef";
    const b = "fedcba9876543210fedcba9876543210";
    const f = data(good);
    f.set("ret.0.description", "كولا");
    f.set("ret.0.quantity", "3");
    f.set("ret.0.reason", "expired");
    f.set("ret.0.photos", `${a},${b}`);
    const r = parseCloseForm(f, lines, focus);
    expect(r.ok && r.form.returns).toEqual([{ description: "كولا", quantity: 3, reason: "expired", photos: [a, b] }]);
    f.set("ret.0.photos", "");
    const none = parseCloseForm(f, lines, focus);
    expect(none.ok && none.form.returns).toEqual([{ description: "كولا", quantity: 3, reason: "expired", photos: [] }]);
  });

  it("a photo value that is not a file id is invalid", () => {
    const f = data(good);
    f.set("ret.0.description", "كولا");
    f.set("ret.0.quantity", "3");
    f.set("ret.0.reason", "expired");
    for (const bad of ["x", "../../etc/passwd", "0123456789abcdef0123456789abcdef,x", "0123456789ABCDEF0123456789ABCDEF"]) {
      f.set("ret.0.photos", bad);
      expect(parseCloseForm(f, lines, focus)).toEqual({ ok: false, errors: { "ret.0.photos": "invalid" } });
    }
  });

  it("a return row with photos but no description or quantity is kept, and its quantity is required", () => {
    const f = data(good);
    f.set("ret.0.description", "");
    f.set("ret.0.quantity", "");
    f.set("ret.0.reason", "expired");
    f.set("ret.0.photos", "0123456789abcdef0123456789abcdef");
    expect(parseCloseForm(f, lines, focus)).toEqual({ ok: false, errors: { "ret.0.quantity": "required" } });
  });

  it("a close with sales only: blank money is allowed, stored as 0 and marked not entered", () => {
    const kinded = lines.map((l) => (l.lineId === "coll" ? { ...l, kind: "collection" as const } : l));
    const r = parseCloseForm(data({ ...good, cashSales: "", "line.coll": "" }), kinded, focus);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.form).toMatchObject({ cashSales: 0, creditSales: 0, collections: 0, expenses: 0, moneyEntered: false });
      expect(r.form.lines).toEqual({ bev: 130, food: 825050 });
    }
  });

  it("any money figure typed (even 0, even only a collection line) marks the money as entered", () => {
    const kinded = lines.map((l) => (l.lineId === "coll" ? { ...l, kind: "collection" as const } : l));
    for (const extra of [{ cashSales: "0" }, { expenses: "5" }, { creditSales: "1" }, { "line.coll": "10" }] as Record<string, string>[]) {
      const r = parseCloseForm(data({ ...good, cashSales: "", "line.coll": "", ...extra }), kinded, focus);
      expect(r.ok && r.form.moneyEntered).toBe(true);
    }
    const standalone = parseCloseForm(data({ ...good, cashSales: "", collections: "3" }), lines.filter((l) => l.lineId !== "coll"), focus);
    expect(standalone.ok && standalone.form.moneyEntered).toBe(true);
  });

  it("money still entered is still checked: an unreadable cash figure is invalid", () => {
    expect(parseCloseForm(data({ ...good, cashSales: "1.234" }), lines, focus)).toEqual({ ok: false, errors: { cashSales: "invalid" } });
  });

  it("a derived total line (the Kinza total) is never read from the form: it is not required and a posted value is ignored", () => {
    const withTotal = [...lines, { lineId: "kinza", unit: "cases" as const, derived: true }];
    const r = parseCloseForm(data({ ...good, "line.kinza": "999" }), withTotal, focus);
    expect(r.ok && r.form.lines).toEqual({ bev: 130, food: 825050, coll: 1900000 });
    expect(parseCloseForm(data(good), withTotal, focus).ok).toBe(true);
  });

  it("food (a sales line) stays required: blank is refused, an explicit 0 is accepted", () => {
    expect(parseCloseForm(data({ ...good, "line.food": "" }), lines, focus)).toEqual({ ok: false, errors: { "line.food": "required" } });
    const zero = parseCloseForm(data({ ...good, "line.food": "0", cashSales: "" }), lines, focus);
    expect(zero.ok && zero.form.lines.food).toBe(0);
  });

  it("an invalid focus field is invalid", () => {
    const r = parseCloseForm(data({ ...good, "focus.cola": "ten" }), lines, focus);
    expect(r).toEqual({ ok: false, errors: { "focus.cola": "invalid" } });
  });

  it("a three-decimal money value is invalid", () => {
    const r = parseCloseForm(data({ ...good, "line.food": "10.123" }), lines, focus);
    expect(r).toEqual({ ok: false, errors: { "line.food": "invalid" } });
  });

  it("a bad return reason is invalid, not rewritten", () => {
    const f = data(good);
    f.set("ret.0.description", "x");
    f.set("ret.0.quantity", "1");
    f.set("ret.0.reason", "stolen");
    expect(parseCloseForm(f, lines, focus)).toEqual({ ok: false, errors: { "ret.0.reason": "invalid" } });
  });

  it("collections is the sum of collection-kind lines when the company has one", () => {
    const kinded = lines.map((l) => (l.lineId === "coll" ? { ...l, kind: "collection" as const } : l));
    const r = parseCloseForm(data(good), kinded, focus);
    expect(r.ok && r.form.collections).toBe(1900000);
  });

  it("without a collection line, an unreadable standalone collections field is invalid", () => {
    const noColl = lines.filter((l) => l.lineId !== "coll");
    const r = parseCloseForm(data({ "line.bev": "130", "line.food": "100", collections: "abc" }), noColl, focus);
    expect(r).toEqual({ ok: false, errors: { collections: "invalid" } });
  });

  it("without a collection line, collections is its own optional field", () => {
    const none = parseCloseForm(data(good), lines, focus);
    expect(none.ok && none.form.collections).toBe(0);
    const typed = parseCloseForm(data({ ...good, collections: "250.5" }), lines, focus);
    expect(typed.ok && typed.form.collections).toBe(25050);
  });

  it("a draft close's form (admin lines filled, money blank) can be confirmed with sales only", () => {
    const fd = new FormData();
    fd.set("date", "2026-11-14");
    fd.set("line.bev", "40");
    const r = parseCloseForm(fd, [{ lineId: "bev", unit: "cases" }], []);
    expect(r.ok && r.form.moneyEntered).toBe(false);
    fd.set("cashSales", "0");
    const typed = parseCloseForm(fd, [{ lineId: "bev", unit: "cases" }], []);
    expect(typed.ok && typed.form.moneyEntered).toBe(true);
  });

  it("an empty optional line is left out, not required and not 0", () => {
    const opt = [lines[0]!, lines[1]!, { ...lines[2]!, optional: true }];
    const r = parseCloseForm(data({ ...good, "line.coll": "" }), opt, focus);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.form.lines).toEqual({ bev: 130, food: 825050 });
  });

  it("a filled optional line is read, and a bad one is still invalid", () => {
    const opt = [lines[0]!, lines[1]!, { ...lines[2]!, optional: true }];
    const ok = parseCloseForm(data(good), opt, focus);
    expect(ok.ok && ok.form.lines["coll"]).toBe(1900000);
    expect(parseCloseForm(data({ ...good, "line.coll": "x" }), opt, focus)).toEqual({
      ok: false,
      errors: { "line.coll": "invalid" },
    });
  });

  it("an omitted optional collection line adds nothing to collections", () => {
    const opt = [lines[0]!, { ...lines[2]!, kind: "collection" as const, optional: true }];
    const r = parseCloseForm(data({ "line.bev": "5", "line.coll": "" }), opt, focus);
    expect(r.ok && r.form.collections).toBe(0);
  });
});

describe("isOptionalLine", () => {
  it("is optional only when created strictly after the close date", () => {
    expect(isOptionalLine("2026-11-13", "2026-11-12")).toBe(true);
    expect(isOptionalLine("2026-11-12", "2026-11-12")).toBe(false);
    expect(isOptionalLine("2026-01-01", "2026-11-12")).toBe(false);
  });
});

describe("zeroEmptiedLines", () => {
  const form = { lines: { bev: 5 } } as { lines: Record<string, number> };
  it("a rep-source optional line left empty over a stored value is replaced by 0", () => {
    const f = zeroEmptiedLines({ ...form, lines: { ...form.lines } }, ["coll"], { lines: { coll: 500 }, admin: {} });
    expect(f.lines).toEqual({ bev: 5, coll: 0 });
  });
  it("an admin-set line keeps its amount (left out), and a line with no stored value stays out", () => {
    const f = zeroEmptiedLines({ ...form, lines: { ...form.lines } }, ["coll", "food"], {
      lines: { coll: 500 },
      admin: { coll: { amount: 500, repAmount: null } },
    });
    expect(f.lines).toEqual({ bev: 5 });
  });
  it("does nothing without a stored close", () => {
    expect(zeroEmptiedLines({ lines: { bev: 5 } }, ["coll"], null).lines).toEqual({ bev: 5 });
  });
});


describe("parseCloseForm: the hidden draftId (R52)", () => {
  const ID = "0123456789abcdef0123456789abcdef";
  it("with a hidden draftId → the ok result has it beside form, not inside", () => {
    const r = parseCloseForm(data({ ...good, draftId: ID }), lines, focus);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draftId).toBe(ID);
    expect(r.form).not.toHaveProperty("draftId");
  });
  it("without it, empty, or not id-shaped → draftId null, and the form is read the same", () => {
    const plain = parseCloseForm(data(good), lines, focus);
    expect(plain.ok && plain.draftId).toBeNull();
    for (const v of ["", "  ", "xyz", ID.toUpperCase(), `${ID}0`, "../etc/passwd"]) {
      const r = parseCloseForm(data({ ...good, draftId: v }), lines, focus);
      expect(r.ok && r.draftId).toBeNull();
      if (r.ok && plain.ok) expect(r.form).toEqual(plain.form);
    }
  });
  it("a draftId never turns a refused form into an accepted one", () => {
    expect(parseCloseForm(data({ ...good, "line.bev": "", draftId: ID }), lines, focus)).toEqual({ ok: false, errors: { "line.bev": "required" } });
  });
});

describe("parseCloseForm: collected by type (cash, POS, transfer)", () => {
  const noColl = [{ lineId: "bev", unit: "cases" as const }];
  it("a blank collections figure is the sum of the types typed", () => {
    const r = parseCloseForm(data({ "line.bev": "10", collectedCash: "34,088.53", collectedPos: "6275.14" }), noColl, []);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.form.collections).toBe(4_036_367);
      expect(r.form).toMatchObject({ collectedCash: 3_408_853, collectedPos: 627_514, collectedTransfer: 0, moneyEntered: true });
    }
  });

  it("a typed collections figure must equal their sum", () => {
    const ok = parseCloseForm(data({ "line.bev": "10", collections: "40363.67", collectedCash: "34088.53", collectedPos: "6275.14" }), noColl, []);
    expect(ok.ok).toBe(true);
    const bad = parseCloseForm(data({ "line.bev": "10", collections: "40000", collectedCash: "34088.53", collectedPos: "6275.14" }), noColl, []);
    expect(bad).toEqual({ ok: false, errors: { collections: "mismatch" } });
  });

  it("stays optional: a close without them is as before, and a sales-only close is still sales only", () => {
    const r = parseCloseForm(data({ "line.bev": "10", collections: "500" }), noColl, []);
    expect(r.ok && r.form.collectedCash).toBeUndefined();
    const f = new FormData();
    f.set("date", "2026-11-14");
    f.set("line.bev", "10");
    const s = parseCloseForm(f, noColl, []);
    expect(s.ok && s.form.moneyEntered).toBe(false);
  });

  it("an unreadable type is invalid, never 0", () => {
    const r = parseCloseForm(data({ "line.bev": "10", collectedPos: "6275,14" }), noColl, []);
    expect(r).toEqual({ ok: false, errors: { collectedPos: "invalid" } });
  });
});
