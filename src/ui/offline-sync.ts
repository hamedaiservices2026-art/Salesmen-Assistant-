import { expired, sendable, settle, validItem, type QueuedClose } from "@/domain/offline/queue";

/** The custom header of the queue's requests (`CLOSE_SYNC_HEADER` on the server). */
export const SYNC_HEADER = "close-queue";
export const SYNC_URL = "/app/close/sync";
/** Fired on `window` whenever the queue changed, so every banner on the page reads it again. */
export const QUEUE_EVENT = "offline-queue-changed";

/** Where the queue lives: IndexedDB in the browser (`offline-store.ts`), memory in tests. */
export type QueueStore = {
  all(): Promise<QueuedClose[]>;
  /** False when it could not be stored (storage blocked or full). */
  put(item: QueuedClose): Promise<boolean>;
  remove(id: string): Promise<void>;
};

export function memoryStore(initial: QueuedClose[] = []): QueueStore {
  const items = new Map(initial.map((i) => [i.id, i]));
  return {
    all: async () => [...items.values()],
    put: async (i) => {
      items.set(i.id, i);
      return true;
    },
    remove: async (id) => {
      items.delete(id);
    },
  };
}

export type SyncReport = {
  /** The days sent (or already applied). */
  synced: string[];
  /** The days the server refused: the rep opens them. */
  attention: string[];
  /** Stopped early: no signal, signed out or a server error; the rest waits for the next try. */
  stopped: boolean;
};

let running = false;

/**
 * Sends this rep's typed closes waiting on the phone, oldest first, one at a time, each with its
 * submission key (a retry is never applied twice) and the version of the day it was based on.
 * Photo closes are never sent here: the rep reads them himself and confirms the draft. Stops at
 * the first close that could not be answered. Never throws.
 */
export async function syncQueue(
  store: QueueStore,
  userKey: string,
  deps: { fetch: (url: string, init: RequestInit) => Promise<Response>; now: () => number },
): Promise<SyncReport> {
  const report: SyncReport = { synced: [], attention: [], stopped: false };
  if (running) return report;
  running = true;
  try {
    const all = (await store.all()).filter(validItem);
    const now = deps.now();
    for (const old of all.filter((i) => expired(i, now))) await store.remove(old.id);
    for (const item of sendable(all, userKey, now)) {
      let response: { status: number; body: unknown } | null = null;
      try {
        const res = await deps.fetch(SYNC_URL, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "content-type": "application/json", "x-requested-with": SYNC_HEADER },
          body: JSON.stringify({ key: item.id, userKey: item.userKey, base: item.base, fields: item.fields }),
        });
        response = { status: res.status, body: await res.json().catch(() => null) };
      } catch {
        response = null;
      }
      const r = settle(item, response);
      if (r.remove) {
        await store.remove(item.id);
        report.synced.push(item.date);
      } else {
        await store.put(r.item);
        if (r.outcome === "attention") report.attention.push(item.date);
        else {
          report.stopped = true;
          break;
        }
      }
    }
  } catch {
    report.stopped = true;
  } finally {
    running = false;
  }
  return report;
}
