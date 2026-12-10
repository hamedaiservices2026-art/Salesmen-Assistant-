// Bulk import of reps and supervisors from Excel (plan 4 D4). Pure: reads the sheet's cells (header
// on row 1) into accounts to create, or row errors. The server checks the logins against the
// database and creates the accounts all or nothing.

import type { Locale } from "@/i18n/config";
import { normalizeText, westernDigits } from "./text";

export const REP_IMPORT_COLUMNS = ["name", "login", "role", "supervisor", "language"] as const;
export type RepImportColumn = (typeof REP_IMPORT_COLUMNS)[number];
/** Required columns; `supervisor` and `language` may be left out of the file. */
export const REP_IMPORT_REQUIRED: readonly RepImportColumn[] = ["name", "login", "role"];

/** Accounts one file may create; a larger team is imported in several files. */
export const REP_IMPORT_MAX_ROWS = 200;
const NAME_MAX = 100;
const MAX_CELL_TEXT = 200;

/** Rep and supervisor logins (the same rule as the Reps page): 3 to 32 of a-z, 0-9, dot, underscore, hyphen. */
export const PIN_LOGIN = /^[a-z0-9._-]{3,32}$/;

const HEADER_ALIASES: Record<RepImportColumn, string[]> = {
  name: ["name", "الاسم", "اسم المندوب", "نام"],
  login: ["login", "phone", "mobile", "username", "اسم المستخدم", "الجوال", "رقم الجوال", "الدخول", "لاگ ان", "فون"],
  role: ["role", "الدور", "الصفة", "کردار"],
  supervisor: ["supervisor", "supervisor login", "المشرف", "دخول المشرف", "سپروائزر"],
  language: ["language", "lang", "اللغة", "زبان"],
};

const ROLE_WORDS: Record<string, "rep" | "supervisor"> = {
  rep: "rep",
  "sales rep": "rep",
  salesman: "rep",
  مندوب: "rep",
  "مندوب مبيعات": "rep",
  نمائندہ: "rep",
  supervisor: "supervisor",
  مشرف: "supervisor",
  سپروائزر: "supervisor",
};

const LANGUAGE_WORDS: Record<string, Locale> = {
  ar: "ar",
  arabic: "ar",
  عربي: "ar",
  العربية: "ar",
  en: "en",
  english: "en",
  إنجليزي: "en",
  انجليزي: "en",
  ur: "ur",
  urdu: "ur",
  أردو: "ur",
  اردو: "ur",
};

export type RepImportErrorCode =
  | "missing"
  | "invalid_login"
  | "invalid_role"
  | "invalid_language"
  | "name_too_long"
  | "duplicate"
  | "taken"
  | "unknown_supervisor"
  | "supervisor_not_for_supervisor"
  | "too_many_rows";

export type RepImportError = { row: number; column?: RepImportColumn; code: RepImportErrorCode };

export type RepImportRow = {
  row: number;
  name: string;
  login: string;
  role: "rep" | "supervisor";
  /** The supervisor's login (an existing supervisor of the company, or one created by this file), or null. */
  supervisorLogin: string | null;
  /** null: the company's default language. */
  locale: Locale | null;
};

export type RepImportParse =
  | { ok: true; rows: RepImportRow[]; errors: RepImportError[] }
  | { ok: false; error: "empty" | "missing_columns" | "duplicate_columns"; columns?: string[] };

function text(v: unknown): string | null {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v === "string") return v.length > MAX_CELL_TEXT ? null : normalizeText(v);
  return null;
}

/**
 * A login as typed or pasted: Arabic-Indic digits made Western, spaces and dashes inside a phone
 * number dropped, a leading `+` or `00` of an international number dropped, lower case.
 */
export function normalizeLogin(raw: string): string {
  let s = westernDigits(raw).replace(/\s+/g, "").toLowerCase();
  if (/^\+?[0-9()\-]+$/.test(s)) s = s.replace(/[()\-]/g, "").replace(/^\+/, "");
  return s;
}

const headerKey = (v: unknown): string => (typeof v === "string" ? normalizeText(v).toLowerCase() : "");

/**
 * The sheet (`grid[r][c]`, 0-based, row 0 the header) as accounts to create. Every problem is a row
 * error; nothing is guessed. `existing`: the logins already used by any account (lower case), and the
 * active supervisors of the caller's company by login.
 */
export function parseRepImport(
  grid: readonly (readonly unknown[])[],
  existing: { takenLogins: ReadonlySet<string>; supervisors: ReadonlySet<string> },
): RepImportParse {
  const header = grid[0] ?? [];
  const columnOf = new Map<RepImportColumn, number>();
  const duplicates: string[] = [];
  header.forEach((cell, c) => {
    const key = headerKey(cell);
    const col = REP_IMPORT_COLUMNS.find((name) => HEADER_ALIASES[name].some((a) => normalizeText(a).toLowerCase() === key));
    if (!col) return;
    if (columnOf.has(col)) duplicates.push(col);
    else columnOf.set(col, c);
  });
  if (duplicates.length > 0) return { ok: false, error: "duplicate_columns", columns: [...new Set(duplicates)] };
  const data = grid
    .map((cells, i) => ({ row: i + 1, cells }))
    .slice(1)
    .filter((r) => r.cells.some((v) => (text(v) ?? "x") !== ""));
  if (columnOf.size === 0 && data.length === 0) return { ok: false, error: "empty" };
  const missing = REP_IMPORT_REQUIRED.filter((c) => !columnOf.has(c));
  if (missing.length > 0) return { ok: false, error: "missing_columns", columns: [...missing] };
  if (data.length === 0) return { ok: false, error: "empty" };
  if (data.length > REP_IMPORT_MAX_ROWS) return { ok: true, rows: [], errors: [{ row: 0, code: "too_many_rows" }] };

  const cell = (cells: readonly unknown[], col: RepImportColumn): string | null => {
    const c = columnOf.get(col);
    return c === undefined ? "" : text(cells[c] ?? null);
  };

  const errors: RepImportError[] = [];
  const parsed: RepImportRow[] = [];
  const seen = new Set<string>();
  for (const { row, cells } of data) {
    const fail = (column: RepImportColumn | undefined, code: RepImportErrorCode) => errors.push(column ? { row, column, code } : { row, code });
    const name = cell(cells, "name");
    if (name === null || name === "") { fail("name", "missing"); continue; }
    if (name.length > NAME_MAX) { fail("name", "name_too_long"); continue; }
    const rawLogin = cell(cells, "login");
    if (rawLogin === null) { fail("login", "invalid_login"); continue; }
    if (rawLogin === "") { fail("login", "missing"); continue; }
    const login = normalizeLogin(rawLogin);
    if (!PIN_LOGIN.test(login)) { fail("login", "invalid_login"); continue; }
    const rawRole = cell(cells, "role");
    if (rawRole === "") { fail("role", "missing"); continue; }
    const role = rawRole === null ? undefined : ROLE_WORDS[rawRole.toLowerCase()];
    if (!role) { fail("role", "invalid_role"); continue; }
    const rawLang = cell(cells, "language");
    let locale: Locale | null = null;
    if (rawLang === null) { fail("language", "invalid_language"); continue; }
    if (rawLang !== "") {
      const l = LANGUAGE_WORDS[rawLang.toLowerCase()];
      if (!l) { fail("language", "invalid_language"); continue; }
      locale = l;
    }
    const rawSup = cell(cells, "supervisor");
    if (rawSup === null) { fail("supervisor", "unknown_supervisor"); continue; }
    const supervisorLogin = rawSup === "" ? null : normalizeLogin(rawSup);
    if (supervisorLogin !== null && role === "supervisor") { fail("supervisor", "supervisor_not_for_supervisor"); continue; }
    if (seen.has(login)) { fail("login", "duplicate"); continue; }
    seen.add(login);
    if (existing.takenLogins.has(login)) { fail("login", "taken"); continue; }
    parsed.push({ row, name, login, role, supervisorLogin, locale });
  }
  // A supervisor is an active supervisor of the company already, or a supervisor row of this file.
  const fileSupervisors = new Set(parsed.filter((r) => r.role === "supervisor").map((r) => r.login));
  const rows: RepImportRow[] = [];
  for (const r of parsed) {
    if (r.supervisorLogin !== null && !existing.supervisors.has(r.supervisorLogin) && !fileSupervisors.has(r.supervisorLogin)) {
      errors.push({ row: r.row, column: "supervisor", code: "unknown_supervisor" });
      continue;
    }
    rows.push(r);
  }
  errors.sort((a, b) => a.row - b.row);
  return { ok: true, rows, errors };
}
