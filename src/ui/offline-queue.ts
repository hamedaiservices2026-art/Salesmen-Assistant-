import { enqueue, formFields, photosFit, validItem, type QueuedClose } from "@/domain/offline/queue";
import { idbStore, notifyQueueChanged, requestBackgroundSync, roomFor } from "./offline-store";
import { syncQueue, type SyncReport } from "./offline-sync";

// The page's side of the offline close queue (plan 4 C2): what the close screen and the banner call.

function newKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // An old browser without randomUUID: 128 random bits as hex.
    const b = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }
}

async function add(item: QueuedClose): Promise<"ok" | "full" | "storage"> {
  try {
    const all = await idbStore.all();
    const out = enqueue(all, item);
    if (!out.ok) return "full";
    if (!(await idbStore.put(item))) return "storage";
    const keep = new Set(out.items.map((i) => i.id));
    for (const old of all) if (!keep.has(old.id)) await idbStore.remove(old.id);
    notifyQueueChanged();
    void requestBackgroundSync();
    return "ok";
  } catch {
    return "storage";
  }
}

/** A typed close kept on the phone: the form's text fields only, with the version of the day the page showed. */
export function queueManualClose(i: { userKey: string; date: string; base: string | null; data: FormData }): Promise<"ok" | "full" | "storage"> {
  return add({
    id: newKey(),
    userKey: i.userKey,
    date: i.date,
    createdAt: Date.now(),
    kind: "manual",
    fields: formFields(i.data.entries()),
    base: i.base,
    photos: [],
    status: "pending",
    errors: {},
    attempts: 0,
  });
}

/** Report photos kept on the phone (at most 6), read only when the rep opens them with signal and taps Read. */
export async function queuePhotos(i: { userKey: string; date: string; photos: Blob[] }): Promise<"ok" | "full" | "storage" | "too_many" | "too_large"> {
  const queued = (await idbStore.all()).filter((x) => x.kind === "photos" && !(x.userKey === i.userKey && x.date === i.date));
  const queuedBytes = queued.flatMap((x) => x.photos).reduce<number>((n, p) => n + (p instanceof Blob ? p.size : 0), 0);
  const fit = photosFit(i.photos.map((p) => p.size), queuedBytes);
  if (fit !== "ok") return fit;
  if (!(await roomFor(i.photos.reduce((n, p) => n + p.size, 0)))) return "storage";
  return add({
    id: newKey(),
    userKey: i.userKey,
    date: i.date,
    createdAt: Date.now(),
    kind: "photos",
    fields: [],
    base: null,
    photos: i.photos,
    status: "pending",
    errors: {},
    attempts: 0,
  });
}

/** One of this rep's queued items, or null. */
export async function loadQueued(id: string, userKey: string): Promise<QueuedClose | null> {
  const item = (await idbStore.all()).find((x) => x.id === id);
  return item && validItem(item) && item.userKey === userKey ? item : null;
}

export async function removeQueued(id: string): Promise<void> {
  await idbStore.remove(id);
  notifyQueueChanged();
}

/** Sends what is waiting (typed closes only), then tells every banner on the page. */
export async function runSync(userKey: string): Promise<SyncReport> {
  const report = await syncQueue(idbStore, userKey, { fetch: (u, init) => fetch(u, init), now: () => Date.now() });
  notifyQueueChanged();
  return report;
}

/** Whether the browser says it is offline (an unknown state counts as online: the server answers). */
export function isOffline(): boolean {
  try {
    return navigator.onLine === false;
  } catch {
    return false;
  }
}
