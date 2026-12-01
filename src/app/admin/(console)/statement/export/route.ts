import { requireRole } from "@/server/auth/guard";
import { buildStatementWorkbook } from "@/server/admin/statement-xlsx";
import { getCompanyPrefs } from "@/server/repos/company";
import { statementFor } from "@/server/repos/statement";
import { currentDay } from "@/server/today";
import { parseYm } from "@/ui/history-rows";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

/**
 * One rep's monthly statement as an Excel file, admin only. A caller who is not a signed-in admin is
 * redirected by `requireRole` before anything is read; a rep the admin may not read (another
 * company's, or not a seller) and a malformed or future month are 404. The file name holds only the
 * month, never a typed name.
 */
export async function GET(request: Request): Promise<Response> {
  const ctx = await requireRole(["admin"]);
  const url = new URL(request.url);
  const ym = url.searchParams.get("ym") ?? "";
  const repId = url.searchParams.get("rep") ?? "";
  const prefs = await getCompanyPrefs(ctx);
  const today = currentDay(prefs.timeZone);
  const parsed = parseYm(ym, today);
  if (!parsed || repId === "") return notFound();
  const st = await statementFor(ctx, { repId, ...parsed, today });
  if (!st) return notFound();
  const file = await buildStatementWorkbook(st, { currency: prefs.currency });
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": XLSX,
      "Content-Disposition": `attachment; filename="statement-${ym}.xlsx"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
