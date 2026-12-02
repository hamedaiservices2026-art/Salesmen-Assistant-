/*
 * The app's service worker (plan 4 C2 offline close, C3 web push).
 *
 * What it caches, and only this: the offline page (/offline, which holds no personal data: the
 * rep's figures and form layout stay in the page's own IndexedDB) and static files whose names
 * change with every build (/_next/static/*), the icons and the manifest. It never caches a signed-in
 * page, an API answer, a server action, or a private photo (/files/*): those always go to the network.
 *
 * Versioned: the page registers /sw.js?v=<build>; each build has its own cache, and the old ones are
 * deleted when the new worker takes over. It sends the offline close queue in the background where
 * the browser supports Background Sync (the page sends it too: iPhone has no background sync).
 */

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const CACHE_PREFIX = "sa-shell-";
const CACHE = CACHE_PREFIX + VERSION;
const OFFLINE_URL = "/offline";
const STATIC_PATHS = [/^\/_next\/static\//, /^\/icons\/[\w.-]+$/, /^\/favicon\.ico$/, /^\/manifest\.webmanifest$/];
const NEVER = [/^\/files\//, /^\/api\//, /^\/admin(\/|$)/];

// The page's offline database (src/ui/offline-store.ts uses the same names).
const DB_NAME = "sa-offline";
const DB_VERSION = 1;
const QUEUE = "queue";
const META = "meta";
const QUEUE_TTL_MS = 14 * 24 * 3600 * 1000;
const SYNC_TAG = "close-queue";

/** Whether a GET for this path may be answered from the cache (static, build-named files only). */
function isStaticPath(pathname) {
  if (NEVER.some((re) => re.test(pathname))) return false;
  return STATIC_PATHS.some((re) => re.test(pathname));
}

/** Whether a navigation to this path falls back to the offline page when the network fails. */
function hasOfflineFallback(pathname) {
  return pathname === "/app" || pathname.startsWith("/app/") || pathname === OFFLINE_URL;
}

/** The offline page and the static files it loads, into this version's cache. Never throws. */
async function precacheShell() {
  try {
    const cache = await caches.open(CACHE);
    const res = await fetch(OFFLINE_URL, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok || res.redirected) return;
    await cache.put(OFFLINE_URL, res.clone());
    const html = await res.text();
    const assets = new Set(["/icons/icon-192.png"]);
    for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+)"/g)) assets.add(m[1]);
    await Promise.all(
      [...assets].map(async (path) => {
        try {
          const r = await fetch(path, { credentials: "same-origin" });
          if (r.ok) await cache.put(path, r);
        } catch {
          // one missing file does not stop the rest
        }
      }),
    );
  } catch {
    // offline at install: the next page load refreshes the shell
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === "basic") await cache.put(request, res.clone());
  return res;
}

async function offlineFallback(request) {
  try {
    return await fetch(request);
  } catch (e) {
    const cache = await caches.open(CACHE);
    const page = await cache.match(OFFLINE_URL);
    if (page) return page;
    throw e;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER.some((re) => re.test(url.pathname))) return;
  if (request.mode === "navigate") {
    // Signed-in pages always come from the network; only a failure shows the offline page.
    if (hasOfflineFallback(url.pathname)) event.respondWith(offlineFallback(request));
    return;
  }
  if (isStaticPath(url.pathname)) event.respondWith(cacheFirst(request));
});

self.addEventListener("message", (event) => {
  const data = event.data;
  // The page asks for the offline page again (after a language change, or once per visit).
  if (data && data.type === "refresh-shell") event.waitUntil(precacheShell());
});

// ---- the offline close queue (Background Sync) ----

function openDb() {
  return new Promise((resolve) => {
    try {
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

function op(db, store, mode, fn) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : true);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** The same rule as `settle` in src/domain/offline/queue.ts: "remove", "attention" or "wait". */
function settleResponse(status, body) {
  const b = body && typeof body === "object" ? body : {};
  if (status === 200 && (b.result === "synced" || b.result === "duplicate")) return { action: "remove" };
  if ((status === 200 && b.result === "attention") || status === 400) {
    const ok =
      status === 200 &&
      b.errors &&
      typeof b.errors === "object" &&
      !Array.isArray(b.errors) &&
      Object.keys(b.errors).length > 0 &&
      Object.values(b.errors).every((v) => typeof v === "string");
    return { action: "attention", errors: ok ? b.errors : { request: "invalid" } };
  }
  return { action: "wait" };
}

async function tellPages() {
  const pages = await self.clients.matchAll({ type: "window" });
  for (const p of pages) p.postMessage({ type: "queue-changed" });
}

/** Sends the signed-in rep's typed closes; throws when the network fails so the browser tries again later. */
async function sendQueue() {
  const db = await openDb();
  if (!db) return;
  try {
    const session = await op(db, META, "readonly", (s) => s.get("session"));
    const userKey = session && typeof session.userKey === "string" ? session.userKey : null;
    if (!userKey) return;
    const all = (await op(db, QUEUE, "readonly", (s) => s.getAll())) || [];
    const now = Date.now();
    const due = all
      .filter((i) => i && i.userKey === userKey && i.kind === "manual" && i.status === "pending" && typeof i.createdAt === "number" && now - i.createdAt <= QUEUE_TTL_MS)
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const item of due) {
      // A network failure throws out of here: the browser fires the sync again later.
      const res = await fetch("/app/close/sync", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json", "x-requested-with": "close-queue" },
        body: JSON.stringify({ key: item.id, userKey: item.userKey, base: item.base, fields: item.fields }),
      });
      const body = await res.json().catch(() => null);
      const r = settleResponse(res.status, body);
      if (r.action === "remove") await op(db, QUEUE, "readwrite", (s) => s.delete(item.id));
      else if (r.action === "attention") await op(db, QUEUE, "readwrite", (s) => s.put({ ...item, status: "attention", errors: r.errors, attempts: item.attempts + 1 }));
      else {
        await op(db, QUEUE, "readwrite", (s) => s.put({ ...item, attempts: item.attempts + 1 }));
        break;
      }
    }
  } finally {
    db.close();
    await tellPages();
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(sendQueue());
});

// ---- web push (plan 4 C3) ----

/** Only a path inside the app is opened from a notification (never another site). */
function safeAppPath(url) {
  return typeof url === "string" && /^\/app(\/|\?|$)/.test(url) && !url.startsWith("//") ? url : "/app";
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 120) : "";
  if (!title) return;
  const body = typeof data.body === "string" ? data.body.slice(0, 300) : "";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: typeof data.tag === "string" ? data.tag.slice(0, 40) : undefined,
      data: { url: safeAppPath(data.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = safeAppPath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const target = new URL(path, self.location.origin).href;
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const p of pages) {
        if (new URL(p.url).origin === self.location.origin && "focus" in p) {
          await p.focus();
          if ("navigate" in p) await p.navigate(target).catch(() => undefined);
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
