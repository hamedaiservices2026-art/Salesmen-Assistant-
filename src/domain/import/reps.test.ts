import { describe, expect, it } from "vitest";
import { normalizeLogin, parseRepImport } from "./reps";

// Plan 4 D4: the reps Excel file read into accounts, or row errors. Nothing is guessed.

const H = ["name", "login", "role", "supervisor", "language"];
const none = { takenLogins: new Set<string>(), supervisors: new Set<string>() };

describe("normalizeLogin", () => {
  it("phone numbers: Arabic digits, spaces, dashes, + and brackets dropped", () => {
    expect(normalizeLogin("+966 ٥٥١-٢٣٤ ٥٦٧")).toBe("966551234567");
    expect(normalizeLogin("(055) 123 4567")).toBe("0551234567");
    expect(normalizeLogin("Ahmed.K")).toBe("ahmed.k");
  });
});

describe("parseRepImport", () => {
  it("reads reps and supervisors with their supervisor (existing or in the file) and language", () => {
    const r = parseRepImport(
      [H, ["أحمد", "0551234567", "rep", "sami", "ar"], ["سامي ٢", "sami2", "supervisor", "", ""], ["علي", "ali", "مندوب", "SAMI2", "English"], [], ["", "", "", "", ""]],
      { takenLogins: new Set(), supervisors: new Set(["sami"]) },
    );
    expect(r).toEqual({
      ok: true,
      errors: [],
      rows: [
        { row: 2, name: "أحمد", login: "0551234567", role: "rep", supervisorLogin: "sami", locale: "ar" },
        { row: 3, name: "سامي ٢", login: "sami2", role: "supervisor", supervisorLogin: null, locale: null },
        { row: 4, name: "علي", login: "ali", role: "rep", supervisorLogin: "sami2", locale: "en" },
      ],
    });
  });

  it("Arabic headers, optional columns left out, numbers as cells", () => {
    const r = parseRepImport([["الاسم", "الجوال", "الدور"], ["خالد", 551112222, "مشرف"]], none);
    expect(r).toMatchObject({ ok: true, errors: [], rows: [{ login: "551112222", role: "supervisor", supervisorLogin: null }] });
  });

  it("every row problem is reported with its row and column", () => {
    const r = parseRepImport(
      [
        H,
        ["", "a1", "rep"],
        ["A", "", "rep"],
        ["B", "ab", "rep"],
        ["C", "ccc", "boss"],
        ["D", "ddd", "rep", "", "fr"],
        ["E", "taken1", "rep"],
        ["F", "fff", "rep", "nobody"],
        ["G", "ggg", "supervisor", "sami"],
        ["H", "fff", "rep"],
        ["x".repeat(101), "iii", "rep"],
        [{ unsupported: true }, "jjj", "rep"],
      ],
      { takenLogins: new Set(["taken1"]), supervisors: new Set(["sami"]) },
    );
    expect(r.ok && r.errors).toEqual([
      { row: 2, column: "name", code: "missing" },
      { row: 3, column: "login", code: "missing" },
      { row: 4, column: "login", code: "invalid_login" },
      { row: 5, column: "role", code: "invalid_role" },
      { row: 6, column: "language", code: "invalid_language" },
      { row: 7, column: "login", code: "taken" },
      { row: 8, column: "supervisor", code: "unknown_supervisor" },
      { row: 9, column: "supervisor", code: "supervisor_not_for_supervisor" },
      { row: 10, column: "login", code: "duplicate" },
      { row: 11, column: "name", code: "name_too_long" },
      { row: 12, column: "name", code: "missing" },
    ]);
  });

  it("a login taken by any account (any company) is refused, case-insensitively", () => {
    const r = parseRepImport([H, ["A", "Ahmed", "rep"]], { takenLogins: new Set(["ahmed"]), supervisors: new Set() });
    expect(r.ok && r.errors).toEqual([{ row: 2, column: "login", code: "taken" }]);
  });

  it("file-level problems: empty, missing and repeated columns, too many rows", () => {
    expect(parseRepImport([], none)).toEqual({ ok: false, error: "empty" });
    expect(parseRepImport([H], none)).toEqual({ ok: false, error: "empty" });
    expect(parseRepImport([["name", "login"], ["a", "bbb"]], none)).toEqual({ ok: false, error: "missing_columns", columns: ["role"] });
    expect(parseRepImport([["name", "login", "phone", "role"]], none)).toEqual({ ok: false, error: "duplicate_columns", columns: ["login"] });
    const many = [H, ...Array.from({ length: 201 }, (_, i) => [`n${i}`, `login${i}`, "rep"])];
    expect(parseRepImport(many, none)).toEqual({ ok: true, rows: [], errors: [{ row: 0, code: "too_many_rows" }] });
  });
});
