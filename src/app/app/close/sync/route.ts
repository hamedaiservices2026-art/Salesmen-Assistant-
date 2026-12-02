import { currentCtx } from "@/server/auth/guard";
import { handleCloseSyncPost } from "@/server/offline/close-sync";

/** POST /app/close/sync: one close from the phone's offline queue (see `handleCloseSyncPost`). */
export async function POST(request: Request): Promise<Response> {
  return handleCloseSyncPost(request, await currentCtx());
}
