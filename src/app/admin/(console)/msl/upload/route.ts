import { currentCtx } from "@/server/auth/guard";
import { handleMslUpload } from "@/server/msl/upload-request";

/** POST /admin/msl/upload: check (preview) or apply a "TDP by SKU" file (see `handleMslUpload`). */
export async function POST(request: Request): Promise<Response> {
  return handleMslUpload(request, await currentCtx());
}
