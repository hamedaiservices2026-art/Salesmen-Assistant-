import { requireRole } from "@/server/auth/guard";
import { buildMslTemplate } from "@/server/msl/import";

/** GET /admin/msl/template: the empty "TDP by SKU" template, admin only. */
export async function GET(): Promise<Response> {
  await requireRole(["admin"]);
  const file = await buildMslTemplate();
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="tdp-by-sku-template.xlsx"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
