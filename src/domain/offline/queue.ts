import { MAX_PHOTOS } from "@/domain/ai/report-rows";

// The phone's queue of closes saved with no signal (plan 4 C2). Pure rules: the browser storage
// and the sending live in `src/ui/offline-*.ts`.
//
// What is kept: per close, the rep's own typed fields (text only), the day, the version of the day
// he saw, and for a photo close the report photos he took (local blobs, at most 6). Nothing else.

/** A queued close is dropped from the phone after 14 days (the server keeps its key for 30). */
export const QUEUE_TTL_MS = 14 * 24 * 3_600_000;
/** At most this many items per phone: a full queue refuses a new close rather than drop one. */
export const QUEUE_MAX = 30;
/** One downscaled report photo is well under a megabyte; this caps a bad one. */
export const PHOTO_BYTES_MAX = 4 * 1024 * 1024;
/** All queued photos together. */
export const QUEUE_BYTES_MAX = 36 * 1024 * 1024;

/**
 * `pending`: waiting to be sent (a typed close) or read (photos); `attention`: the server refused
 * it (a figure, the date, or the day changed since) and the rep opens it to check.
 */
export type QueueStatus = "pending" | "attention";

export type QueuedClose<P = unknown> = {
  /** The submission key (client-generated): a retry is never applied twice. */
  id: string;
  /** Whose close: the hash of the signed-in rep (see `userKeyOf`). */
  userKey: string;
  date: string;
  createdAt: number;
  /** `manual`: typed figures, sent automatically; `photos`: report photos, read only when the rep says so. */
  kind: "manual" | "photos";
  fields: [string, string][];
  /** The `updated_at` of the day's close the phone saw; null when none, or filled with no signal. */
  base: string | null;
  photos: P[];
  status: QueueStatus;
  errors: Record<string, string>;
  attempts: number;
};

/** Never kept: an AI receipt or report names (a queued close is a typed one). */
const DROPPED = new Set(["draftId", "unmatched"]);

/** The close form's text fields, in order (files and the AI fields left out). */
export function formFields(entries: Iterable<[string, unknown]>): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, value] of entries) if (typeof value === "string" && !DROPPED.has(name)) out.push([name, value]);
  return out;
}

/** Adds a close; one of the same rep, day and kind that is waiting is replaced (the newer typing wins). */
export function enqueue<P>(items: readonly QueuedClose<P>[], item: QueuedClose<P>): { ok: true; items: QueuedClose<P>[] } | { ok: false; reason: "full" } {
  const kept = items.filter((i) => !(i.userKey === item.userKey && i.date === item.date && i.kind === item.kind) && i.id !== item.id);
  if (kept.length >= QUEUE_MAX) return { ok: false, reason: "full" };
  return { ok: true, items: [...kept, item] };
}

export function expired(item: Pick<QueuedClose, "createdAt">, now: number): boolean {
  return now - item.createdAt > QUEUE_TTL_MS;
}

/** This rep's items still on the phone (another rep's are never shown or sent). */
export function visibleItems<P>(items: readonly QueuedClose<P>[], userKey: string, now: number): QueuedClose<P>[] {
  return items.filter((i) => i.userKey === userKey && !expired(i, now));
}

/** "Waiting to send (n)": typed closes not sent yet plus photos waiting to be read. */
export function waitingCount(items: readonly QueuedClose[], userKey: string, now: number): number {
  return visibleItems(items, userKey, now).filter((i) => i.status === "pending").length;
}

export function attentionItems<P>(items: readonly QueuedClose<P>[], userKey: string, now: number): QueuedClose<P>[] {
  return visibleItems(items, userKey, now).filter((i) => i.status === "attention");
}

/** What is sent automatically: this rep's typed, pending closes, oldest first. */
export function sendable<P>(items: readonly QueuedClose<P>[], userKey: string, now: number): QueuedClose<P>[] {
  return visibleItems(items, userKey, now)
    .filter((i) => i.kind === "manual" && i.status === "pending")
    .sort((a, b) => a.createdAt - b.createdAt);
}

export type SyncOutcome = "synced" | "attention" | "waiting";

/**
 * The server's answer (null: no answer, the network failed) to one queued close: synced or
 * already applied (removed); refused by the checks (kept for the rep, with the codes); anything
 * else (signed out, another rep's session, a server error) waits for the next try.
 */
export function settle<P>(
  item: QueuedClose<P>,
  response: { status: number; body: unknown } | null,
): { remove: true; outcome: "synced" } | { remove: false; outcome: Exclude<SyncOutcome, "synced">; item: QueuedClose<P> } {
  const tried = { ...item, attempts: item.attempts + 1 };
  const body = response?.body !== null && typeof response?.body === "object" ? (response.body as Record<string, unknown>) : {};
  if (response?.status === 200 && (body.result === "synced" || body.result === "duplicate")) return { remove: true, outcome: "synced" };
  if ((response?.status === 200 && body.result === "attention") || response?.status === 400) {
    const errors = response.status === 200 && isCodes(body.errors) ? body.errors : { request: "invalid" };
    return { remove: false, outcome: "attention", item: { ...tried, status: "attention", errors } };
  }
  return { remove: false, outcome: "waiting", item: tried };
}

function isCodes(x: unknown): x is Record<string, string> {
  return x !== null && typeof x === "object" && !Array.isArray(x) && Object.values(x).every((v) => typeof v === "string") && Object.keys(x).length > 0;
}

/** Whether a value read back from the phone's storage is a queued close (storage can hold anything). */
export function validItem(x: unknown): x is QueuedClose {
  if (x === null || typeof x !== "object") return false;
  const i = x as Record<string, unknown>;
  return (
    typeof i.id === "string" &&
    typeof i.userKey === "string" &&
    typeof i.date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(i.date) &&
    typeof i.createdAt === "number" &&
    (i.kind === "manual" || i.kind === "photos") &&
    Array.isArray(i.fields) &&
    i.fields.every((f) => Array.isArray(f) && f.length === 2 && typeof f[0] === "string" && typeof f[1] === "string") &&
    (i.base === null || typeof i.base === "string") &&
    Array.isArray(i.photos) &&
    (i.status === "pending" || i.status === "attention") &&
    i.errors !== null &&
    typeof i.errors === "object" &&
    typeof i.attempts === "number"
  );
}

/** Whether photos of these sizes can be kept: at most 6, each and all together within the budget. */
export function photosFit(sizes: readonly number[], alreadyQueuedBytes = 0): "ok" | "too_many" | "too_large" {
  if (sizes.length > MAX_PHOTOS) return "too_many";
  if (sizes.some((n) => n > PHOTO_BYTES_MAX)) return "too_large";
  const total = sizes.reduce((a, b) => a + b, 0);
  return total + alreadyQueuedBytes > QUEUE_BYTES_MAX ? "too_large" : "ok";
}

const FORM_FIELDS = new Set(["cashSales", "creditSales", "collections", "collectedCash", "collectedPos", "collectedTransfer", "expenses", "loaded", "sold", "returned"]);

/** The amount fields of a queued close (lines, focus items, money, stock), to fill the close form again. */
export function queuedValues(fields: readonly [string, string][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of fields) if (/^(line|focus)\.[\w-]+$/.test(name) || FORM_FIELDS.has(name)) out[name] = value;
  return out;
}

/** The returns of a queued close, in their order, each with its already uploaded photo ids. */
export function queuedReturns(fields: readonly [string, string][]): { description: string; quantity: string; reason: string; photos: string[] }[] {
  const rows = new Map<number, { description: string; quantity: string; reason: string; photos: string[] }>();
  for (const [name, value] of fields) {
    const m = /^ret\.(\d{1,3})\.(description|quantity|reason|photos)$/.exec(name);
    if (!m) continue;
    const i = Number(m[1]);
    const row = rows.get(i) ?? { description: "", quantity: "", reason: "expired", photos: [] };
    if (m[2] === "photos") row.photos = value.split(",").map((x) => x.trim()).filter((x) => x !== "");
    else row[m[2] as "description" | "quantity" | "reason"] = value;
    rows.set(i, row);
  }
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, r]) => r);
}
