import { and, eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { parseRepImport, REP_IMPORT_COLUMNS, REP_IMPORT_MAX_ROWS, type RepImportError, type RepImportRow } from "@/domain/import/reps";
import type { Locale } from "@/i18n/config";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { readGrid } from "@/server/import/xlsx";
import { createUser } from "./users";

// Plan 4 D4: reps and supervisors created in bulk from an Excel file, all or nothing. Each account
// goes through `createUser` (the same checks and invite as the Reps page), inside one transaction:
// any problem and no account is created. The invite links are returned once to the admin who ran
// the import; only their hashes are stored (`invites`), as for an account made on the Reps page.

export const REP_IMPORT_MAX_BYTES = 1024 * 1024;
const GRID_COLUMNS = 12;

export type RepImportPreview = { name: string; login: string; role: "rep" | "supervisor"; supervisorLogin: string | null; locale: Locale | null };
export type RepImportCreated = { name: string; login: string; role: "rep" | "supervisor"; inviteToken: string };

export type RepImportOutcome =
  | { ok: true; mode: "preview"; rows: RepImportPreview[] }
  | { ok: true; mode: "apply"; created: RepImportCreated[] }
  | { ok: false; readError: "not_xlsx" | "empty" | "too_large" | "missing_columns" | "duplicate_columns"; columns?: string[] }
  | { ok: false; errors: RepImportError[] };

/** Every login in use (any company: logins are unique across the platform) and the company's active supervisors. */
async function lookups(db: Db, companyId: string): Promise<{ takenLogins: Set<string>; supervisors: Map<string, string> }> {
  const [all, sups] = await Promise.all([
    db.select({ login: s.users.login }).from(s.users),
    db
      .select({ id: s.users.id, login: s.users.login })
      .from(s.users)
      .where(and(eq(s.users.companyId, companyId), eq(s.users.role, "supervisor"), eq(s.users.active, true))),
  ]);
  return { takenLogins: new Set(all.map((u) => u.login.toLowerCase())), supervisors: new Map(sups.map((u) => [u.login.toLowerCase(), u.id])) };
}

const preview = (r: RepImportRow): RepImportPreview => ({ name: r.name, login: r.login, role: r.role, supervisorLogin: r.supervisorLogin, locale: r.locale });

class Refused extends Error {
  constructor(readonly errors: RepImportError[]) {
    super("rep import refused");
  }
}

/**
 * Reads the file and checks every row. `preview`: nothing is written, the accounts that would be
 * created are returned. `apply`: the same checks again inside one transaction (under a per-company
 * lock), then every account is created through `createUser`, supervisors first so a rep can name a
 * supervisor of the same file; any refusal rolls everything back. Admin only.
 */
export async function runRepImport(ctx: Ctx, data: ArrayBuffer, mode: "preview" | "apply"): Promise<RepImportOutcome> {
  assertRole(ctx, ["admin"]);
  const grid = await readGrid(data, { maxRows: REP_IMPORT_MAX_ROWS + 50, maxColumns: GRID_COLUMNS, maxBytes: REP_IMPORT_MAX_BYTES });
  if (!grid.ok) return { ok: false, readError: grid.error };

  const check = async (db: Db) => {
    const found = await lookups(db, ctx.companyId);
    const parsed = parseRepImport(grid.grid, { takenLogins: found.takenLogins, supervisors: new Set(found.supervisors.keys()) });
    return { found, parsed };
  };
  const first = await check(ctx.db);
  if (!first.parsed.ok) return { ok: false, readError: first.parsed.error, ...(first.parsed.columns ? { columns: first.parsed.columns } : {}) };
  if (first.parsed.errors.length > 0) return { ok: false, errors: first.parsed.errors };
  if (mode === "preview") return { ok: true, mode, rows: first.parsed.rows.map(preview) };

  try {
    const created = await ctx.db.transaction(async (t) => {
      const tx = t as unknown as Db;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rep-import|${ctx.companyId}`}))`);
      const again = await check(tx);
      if (!again.parsed.ok) throw new Refused([{ row: 0, code: "missing" }]);
      if (again.parsed.errors.length > 0) throw new Refused(again.parsed.errors);
      const inTx: Ctx = { ...ctx, db: tx };
      const supervisorId = new Map(again.found.supervisors);
      const out: RepImportCreated[] = [];
      const ordered = [...again.parsed.rows.filter((r) => r.role === "supervisor"), ...again.parsed.rows.filter((r) => r.role === "rep")];
      for (const r of ordered) {
        const result = await createUser(inTx, {
          name: r.name,
          login: r.login,
          role: r.role,
          supervisorId: r.supervisorLogin === null ? null : (supervisorId.get(r.supervisorLogin) ?? null),
          ...(r.locale ? { locale: r.locale } : {}),
        });
        if (!result.ok) {
          const column = result.errors.login ? "login" : result.errors.supervisorId ? "supervisor" : result.errors.name ? "name" : result.errors.locale ? "language" : undefined;
          const code = result.errors.login === "taken" ? "taken" : column === "supervisor" ? "unknown_supervisor" : column === "login" ? "invalid_login" : column === "language" ? "invalid_language" : "missing";
          throw new Refused([{ row: r.row, ...(column ? { column } : {}), code }]);
        }
        if (r.role === "supervisor") supervisorId.set(r.login, result.userId);
        out.push({ name: r.name, login: r.login, role: r.role, inviteToken: result.inviteToken });
      }
      return out;
    });
    return { ok: true, mode, created };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, errors: e.errors };
    throw e;
  }
}

/** The import template: the header row, an example sheet and the company's active supervisors. Admin only. */
export async function buildRepImportTemplate(ctx: Ctx): Promise<Buffer> {
  assertRole(ctx, ["admin"]);
  const sups = await ctx.db
    .select({ name: s.users.name, login: s.users.login })
    .from(s.users)
    .where(and(eq(s.users.companyId, ctx.companyId), eq(s.users.role, "supervisor"), eq(s.users.active, true)));
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("reps");
  sheet.addRow([...REP_IMPORT_COLUMNS]);
  sheet.getRow(1).font = { bold: true };
  for (let c = 1; c <= REP_IMPORT_COLUMNS.length; c++) sheet.getColumn(c).width = 22;
  const help = wb.addWorksheet("شرح");
  help.views = [{ rightToLeft: true }];
  for (const line of [
    ["name", "اسم المندوب أو المشرف (مطلوب)"],
    ["login", "اسم الدخول أو رقم الجوال: أحرف إنجليزية صغيرة أو أرقام، من 3 إلى 32 (مطلوب)"],
    ["role", "rep للمندوب أو supervisor للمشرف (مطلوب)"],
    ["supervisor", "اسم دخول مشرف المندوب: مشرف موجود أو مشرف في نفس الملف (اختياري، للمندوب فقط)"],
    ["language", "ar أو en أو ur، فارغ = لغة الشركة (اختياري)"],
    ["", `الملف يُطبَّق كله أو لا شيء منه، حتى ${REP_IMPORT_MAX_ROWS} حساب في الملف.`],
  ]) help.addRow(line);
  help.getColumn(1).width = 14;
  help.getColumn(2).width = 80;
  const list = wb.addWorksheet("المشرفون");
  list.views = [{ rightToLeft: true }];
  list.addRow(["login", "الاسم"]);
  list.getRow(1).font = { bold: true };
  // A name typed into the app is data: a leading formula sign is escaped (`'`), never evaluated.
  for (const u of sups) list.addRow([u.login, /^[=+\-@\t\r]/.test(u.name) ? `'${u.name}` : u.name]);
  list.getColumn(1).width = 20;
  list.getColumn(2).width = 30;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
