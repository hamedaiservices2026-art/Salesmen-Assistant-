// The "TDP by SKU" Excel export read into rows, all or nothing. Row 1 holds the period and the
// overall TDP%, the header row comes next (found by its column names, not its position), a
// "Grand Total" row is skipped, then one row per outlet × SKU. Pure: the server hands it the cells.

import type { ISODate } from "@/domain/calendar";
import { westernDigits } from "@/domain/digits";
import { categoryFromDescription, categoryFromGrowth, type MslCategory } from "./category";

export type MslRow = {
  row: number;
  route: string | null;
  outletId: string;
  outletName: string | null;
  outletNameAr: string | null;
  segment: string | null;
  channel: string | null;
  skuCode: string;
  description: string | null;
  msl: boolean;
  compliant: boolean | null;
  volume: number | null;
  /** From the growth columns of this row, else the description; null when neither says. */
  category: MslCategory | null;
  categorySource: "growth" | "description" | null;
};

export type MslRowErrorCode =
  | "missing_outlet"
  | "missing_sku"
  | "bad_sku"
  | "bad_msl_flag"
  | "missing_compliance"
  | "bad_compliance"
  | "bad_volume"
  | "duplicate_row"
  | "too_long"
  | "too_many_rows";
export type MslRowError = { row: number; column?: string; code: MslRowErrorCode };

export type MslMeta = { from: ISODate | null; to: ISODate | null; fileTdpH: number | null };
export type MslCounts = { rows: number; outlets: number; mslSkus: number; mslRows: number; compliant: number };

export type MslParse =
  | { ok: true; meta: MslMeta; rows: MslRow[]; errors: MslRowError[]; counts: MslCounts }
  | { ok: false; error: "no_header" | "empty"; missing?: string[] };

export const MSL_MAX_ROWS = 20_000;
const TEXT_MAX = 160;
const HEADER_SEARCH_ROWS = 10;

/** Canonical column → the header spellings accepted (squashed: lower case, letters and digits only). */
const COLUMN_ALIASES: Record<string, string[]> = {
  route: ["route", "routeno", "routenumber", "route#"],
  outletId: ["outletid", "outletcode", "customercode", "customerid"],
  outletName: ["outletname", "customername"],
  outletNameAr: ["outletnamearabic", "customernamearabic"],
  segment: ["customersegment", "segment"],
  channel: ["customerchannel", "channel"],
  skuCode: ["skucode", "itemcode", "sku"],
  description: ["skudescription", "itemdescription", "description"],
  mslFlag: ["mslflag", "msl"],
  compliance: ["compliance"],
  volume: ["volume"],
  csdGrowth: ["csdgrowth"],
  waterGrowth: ["watergrowth"],
  lrbGrowth: ["lrbothergrowth", "lrbothersgrowth"],
};
export const REQUIRED_COLUMNS = ["outletId", "skuCode", "mslFlag", "compliance"] as const;
/** The template's header row, in order. */
export const TEMPLATE_HEADERS = [
  "Route #",
  "Outlet ID",
  "Outlet Name",
  "OutletName (Arabic)",
  "Customer Segment",
  "Customer Channel",
  "SKU Code",
  "SKU Description",
  "MSL Flag",
  "Compliance",
  "Volume",
  "% CSD Growth",
  "% Water Growth",
  "% LRB - Other Growth",
] as const;

const squash = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/[^a-z0-9#]/g, "").replace(/#$/, "#") : "");
const aliasToColumn = new Map<string, string>(Object.entries(COLUMN_ALIASES).flatMap(([c, names]) => names.map((n) => [n, c] as const)));
function columnOf(v: unknown): string | null {
  const k = squash(v);
  return aliasToColumn.get(k) ?? aliasToColumn.get(k.replace(/#/g, "")) ?? null;
}

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v !== "string") return null;
  const s = v
    .replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s === "" ? null : s;
}

/** A code cell (number or text; a number with ".0" from Excel is whole). */
function codeText(v: unknown): string | null {
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? String(v) : null;
  const s = text(v);
  return s === null ? null : westernDigits(s);
}

function num(v: unknown): number | null | "bad" {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : "bad";
  const s = text(v);
  if (s === null) return null;
  const n = Number(westernDigits(s).replace(/,/g, ""));
  return Number.isFinite(n) ? n : "bad";
}

function dateOf(v: unknown): ISODate | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = text(v);
  if (s && /^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return null;
}

function flag(v: unknown): boolean | null {
  const s = text(v)?.toLowerCase();
  if (s === undefined || s === null) return null;
  if (["yes", "y", "true", "1", "نعم"].includes(s)) return true;
  if (["no", "n", "false", "0", "لا"].includes(s)) return false;
  return null;
}

/** "Compliant" → true, "Non-Compliant" / "Non Compliant" → false, blank → null, other → "bad". */
function compliance(v: unknown): boolean | null | "bad" {
  const s = text(v)?.toLowerCase().replace(/[^a-z]/g, "");
  if (s === undefined || s === null || s === "") return null;
  if (s === "compliant") return true;
  if (s === "noncompliant" || s === "notcompliant") return false;
  return "bad";
}

/** The period and overall TDP% from the rows above the header ("From", date, "To", date, "TDP %", 0.92). */
function readMeta(grid: readonly (readonly unknown[])[], headerAt: number): MslMeta {
  const meta: MslMeta = { from: null, to: null, fileTdpH: null };
  for (let r = 0; r < headerAt; r++) {
    const row = grid[r] ?? [];
    for (let c = 0; c < row.length - 1; c++) {
      const k = squash(row[c]);
      const next = row[c + 1];
      if (k === "from" && meta.from === null) meta.from = dateOf(next);
      else if (k === "to" && meta.to === null) meta.to = dateOf(next);
      else if ((k === "tdp" || k === "tdp%") && meta.fileTdpH === null && typeof next === "number" && next >= 0 && next <= 1) meta.fileTdpH = Math.round(next * 10_000);
    }
  }
  return meta;
}

/**
 * Parses the sheet's cells (`grid[r][c]`, 0-based; row numbers reported 1-based as Excel shows them).
 * The header row is the first of the top 10 rows naming `Outlet ID` and `SKU Code`; the required
 * columns are those two, `MSL Flag` and `Compliance`. Every data row is checked and every problem
 * reported by row and column; the caller applies the file only when `errors` is empty.
 */
export function parseTdpGrid(grid: readonly (readonly unknown[])[]): MslParse {
  if (grid.length === 0) return { ok: false, error: "empty" };
  let headerAt = -1;
  let columns = new Map<string, number>();
  for (let r = 0; r < Math.min(HEADER_SEARCH_ROWS, grid.length); r++) {
    const found = new Map<string, number>();
    (grid[r] ?? []).forEach((v, c) => {
      const col = columnOf(v);
      if (col && !found.has(col)) found.set(col, c);
    });
    if (found.has("outletId") && found.has("skuCode")) {
      headerAt = r;
      columns = found;
      break;
    }
  }
  if (headerAt < 0) return { ok: false, error: "no_header", missing: [...REQUIRED_COLUMNS] };
  const missing = REQUIRED_COLUMNS.filter((c) => !columns.has(c));
  if (missing.length > 0) return { ok: false, error: "no_header", missing };

  const cell = (row: readonly unknown[], col: string) => {
    const c = columns.get(col);
    return c === undefined ? null : row[c];
  };
  const rows: MslRow[] = [];
  const errors: MslRowError[] = [];
  const seen = new Set<string>();
  let dataCount = 0;
  for (let r = headerAt + 1; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const line = r + 1;
    if (row.every((v) => text(v) === null)) continue;
    if (row.some((v) => typeof v === "string" && /^\s*grand\s*total\s*$/i.test(v))) continue;
    dataCount += 1;
    if (dataCount > MSL_MAX_ROWS) {
      errors.push({ row: line, code: "too_many_rows" });
      break;
    }
    const before = errors.length;
    const outletId = codeText(cell(row, "outletId"));
    if (outletId === null) errors.push({ row: line, column: "outletId", code: "missing_outlet" });
    else if (outletId.length > 40) errors.push({ row: line, column: "outletId", code: "too_long" });
    const skuCode = codeText(cell(row, "skuCode"));
    if (skuCode === null) errors.push({ row: line, column: "skuCode", code: "missing_sku" });
    else if (!/^[0-9A-Za-z-]{1,20}$/.test(skuCode)) errors.push({ row: line, column: "skuCode", code: "bad_sku" });
    const msl = flag(cell(row, "mslFlag"));
    if (msl === null) errors.push({ row: line, column: "mslFlag", code: "bad_msl_flag" });
    const comp = compliance(cell(row, "compliance"));
    if (comp === "bad") errors.push({ row: line, column: "compliance", code: "bad_compliance" });
    else if (msl === true && comp === null) errors.push({ row: line, column: "compliance", code: "missing_compliance" });
    const volume = num(cell(row, "volume"));
    if (volume === "bad") errors.push({ row: line, column: "volume", code: "bad_volume" });
    if (outletId !== null && skuCode !== null) {
      const key = `${outletId}|${skuCode}`;
      if (seen.has(key)) errors.push({ row: line, column: "skuCode", code: "duplicate_row" });
      seen.add(key);
    }
    if (errors.length > before) continue;

    const description = text(cell(row, "description"));
    const fromGrowth = categoryFromGrowth({ csd: num(cell(row, "csdGrowth")), water: num(cell(row, "waterGrowth")), lrb: num(cell(row, "lrbGrowth")) });
    const fromDesc = fromGrowth ? null : categoryFromDescription(description);
    const short = (v: unknown) => {
      const s = text(v);
      return s === null ? null : Array.from(s).slice(0, TEXT_MAX).join("");
    };
    rows.push({
      row: line,
      route: short(cell(row, "route")),
      outletId: outletId!,
      outletName: short(cell(row, "outletName")),
      outletNameAr: short(cell(row, "outletNameAr")),
      segment: short(cell(row, "segment")),
      channel: short(cell(row, "channel")),
      skuCode: skuCode!,
      description: description === null ? null : Array.from(description).slice(0, TEXT_MAX).join(""),
      msl: msl!,
      compliant: msl ? (comp as boolean) : null,
      volume: volume as number | null,
      category: fromGrowth ?? fromDesc,
      categorySource: fromGrowth ? "growth" : fromDesc ? "description" : null,
    });
  }
  if (rows.length === 0 && errors.length === 0) return { ok: false, error: "empty" };
  return { ok: true, meta: readMeta(grid, headerAt), rows, errors, counts: countRows(rows) };
}

export function countRows(rows: readonly MslRow[]): MslCounts {
  const outlets = new Set(rows.map((r) => r.outletId));
  const msl = rows.filter((r) => r.msl);
  return {
    rows: rows.length,
    outlets: outlets.size,
    mslSkus: new Set(msl.map((r) => r.skuCode)).size,
    mslRows: msl.length,
    compliant: msl.filter((r) => r.compliant === true).length,
  };
}

/**
 * The category each SKU code gets from the whole file: a growth column on any row of that SKU wins
 * (the file says it), else the description guess, else null.
 */
export function skuCategories(rows: readonly MslRow[]): Map<string, { category: MslCategory | null; source: "growth" | "description" | null }> {
  const out = new Map<string, { category: MslCategory | null; source: "growth" | "description" | null }>();
  for (const r of rows) {
    const cur = out.get(r.skuCode);
    if (!cur || (cur.source !== "growth" && r.categorySource === "growth") || (cur.source === null && r.categorySource !== null)) {
      out.set(r.skuCode, { category: r.category, source: r.categorySource });
    }
  }
  return out;
}
