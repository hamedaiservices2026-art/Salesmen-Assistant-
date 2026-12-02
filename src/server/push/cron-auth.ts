import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether a cron request carries `Authorization: Bearer <CRON_SECRET>` (what Vercel Cron sends when
 * the variable is set). Compared in constant time over SHA-256 digests (equal lengths whatever was
 * sent). No secret, or one shorter than 16 characters, refuses every request: the route never runs open.
 */
export function cronAuthorized(authorization: string | null, secret: string | undefined): boolean {
  if (typeof secret !== "string" || secret.length < 16) return false;
  const sent = typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const a = createHash("sha256").update(sent).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b) && sent.length > 0;
}
