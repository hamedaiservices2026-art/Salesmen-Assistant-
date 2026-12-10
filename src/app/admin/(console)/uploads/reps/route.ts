import { currentCtx } from "@/server/auth/guard";
import { handleRepImport } from "@/server/admin/rep-import-request";

/** POST /admin/uploads/reps: check (mode=preview) or create (mode=apply) the accounts of a reps Excel file. Admin only. */
export async function POST(request: Request): Promise<Response> {
  return handleRepImport(request, await currentCtx());
}
