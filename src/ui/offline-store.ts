import { validItem, type QueuedClose } from "@/domain/offline/queue";
import { QUEUE_EVENT, type QueueStore } from "./offline-sync";

// The phone's offline storage (IndexedDB), shared with the service worker (`public/sw.js` opens the
// same database by these names). Every call is wrapped: private windows, blocked storage or a full
// disk give null/false, never an exception in the page.

export const DB_NAME = "sa-offline";
export const DB_VERSION = 1;
export const QUEUE = "queue";
export const META = "meta";

/**
 * Set by sign-out: from then on this page writes nothing (a send still in flight must not put a
 * close back into a database just deleted). The next signed-in app screen resumes it.
 */
let cleared = false;

/** The signed-in app screen mounted: the offline storage is in use again. */
export function resumeOffline(): void {
  cleared = false;
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (cleared || typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(QUEUE)) db.createObjectStore(QUEUE, { keyPath: "id" });
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "k" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T> | null): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(store, mode);
      const req = op(tx.objectStore(store));
      let value: T | null = null;
      if (req) req.onsuccess = () => (value = req.result);
      tx.oncomplete = () => {
        db.close();
        resolve(req ? value : (true as unknown as T));
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/** The queue in IndexedDB. A put that fails (quota, blocked storage) returns false. */
export const idbStore: QueueStore = {
  async all() {
    const rows = await run<unknown[]>(QUEUE, "readonly", (s) => s.getAll());
    return (rows ?? []).filter(validItem);
  },
  async put(item: QueuedClose) {
    return (await run(QUEUE, "readwrite", (s) => s.put(item))) !== null;
  },
  async remove(id: string) {
    await run(QUEUE, "readwrite", (s) => s.delete(id));
  },
};

export async function getMeta(k: string): Promise<Record<string, unknown> | null> {
  const row = await run<unknown>(META, "readonly", (s) => s.get(k));
  return row !== null && typeof row === "object" ? (row as Record<string, unknown>) : null;
}

export async function setMeta(k: string, value: Record<string, unknown>): Promise<boolean> {
  return (await run(META, "readwrite", (s) => s.put({ ...value, k }))) !== null;
}

/** Whether `bytes` more fit in the browser's storage quota (with a margin); true when it cannot tell. */
export async function roomFor(bytes: number): Promise<boolean> {
  try {
    const est = await navigator.storage?.estimate?.();
    if (!est || typeof est.quota !== "number" || typeof est.usage !== "number") return true;
    return est.usage + bytes < est.quota * 0.8;
  } catch {
    return true;
  }
}

/** Sign-out: the whole offline database goes (the queue, the session note, the form layout). */
export function clearOffline(): Promise<void> {
  cleared = true;
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve();
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function notifyQueueChanged(): void {
  try {
    window.dispatchEvent(new Event(QUEUE_EVENT));
  } catch {
    // no window (tests)
  }
}

/** Asks the service worker to send the queue when the signal returns, where the browser can (Chrome on Android); iPhone relies on the page. */
export async function requestBackgroundSync(): Promise<void> {
  try {
    // `ready` never settles without a service worker: give up after two seconds.
    const reg = await Promise.race([navigator.serviceWorker?.ready, new Promise<undefined>((r) => setTimeout(() => r(undefined), 2000))]);
    const sync = (reg as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } } | undefined)?.sync;
    await sync?.register("close-queue");
  } catch {
    // not supported, or no service worker
  }
}
