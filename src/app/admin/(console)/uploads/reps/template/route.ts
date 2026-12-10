import { requireRole } from "@/server/auth/guard";
import { buildRepImportTemplate } from "@/server/admin/rep-import";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The reps import template, admin only (`requireRole` redirects anyone else before anything is read). */
export async function GET(): Promise<Response> {
  const ctx = await requireRole(["admin"]);
  const file = await buildRepImportTemplate(ctx);
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": XLSX,
      "Content-Disposition": 'attachment; filename="reps-template.xlsx"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
