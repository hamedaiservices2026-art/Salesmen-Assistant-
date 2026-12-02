// A close sent from the rep's phone queue (plan 4 C2, offline close). Pure rules shared by the
// server's save and the phone's queue.

/** A client-generated submission key: 16 to 64 characters of letters, digits, `-` and `_` (a UUID fits). */
export function isSubmissionKey(key: unknown): key is string {
  return typeof key === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(key);
}

/**
 * Whether the day's close on the server changed since the phone saw it, so a queued close must not
 * overwrite it (the rep checks it instead). `seen` is the `updated_at` (ISO) of the close the page
 * showed when the rep filled the form, or null when there was none or the form was filled with no
 * signal. An admin upload's unconfirmed close (`draft`) never blocks: the rep has not confirmed
 * anything there, and the admin's lines win over what he typed anyway.
 */
export function isStale(current: { status: "draft" | "confirmed"; updatedAt: Date } | null, seen: string | null): boolean {
  if (current === null) return false;
  if (seen === null) return current.status === "confirmed";
  const t = Date.parse(seen);
  if (!Number.isFinite(t)) return true;
  return current.updatedAt.getTime() > t;
}
