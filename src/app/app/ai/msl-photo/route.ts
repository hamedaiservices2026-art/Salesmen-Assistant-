import { currentCtx } from "@/server/auth/guard";
import { handleMslPhotoPost } from "@/server/msl/photo";

/** Upload, decode and one provider call must fit. */
export const maxDuration = 60;

/** POST /app/ai/msl-photo: one photo of the handheld's MSI Review screen read into a draft (see `handleMslPhotoPost`). */
export async function POST(request: Request): Promise<Response> {
  return handleMslPhotoPost(request, await currentCtx());
}
