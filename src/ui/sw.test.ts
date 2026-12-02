import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { settle, type QueuedClose } from "@/domain/offline/queue";
import { DB_NAME, DB_VERSION, META, QUEUE } from "./offline-store";
import { SYNC_HEADER, SYNC_URL } from "./offline-sync";

const SOURCE = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");

/** Loads the service worker in a sandbox with a fake `self`; returns its handlers and globals. */
function load() {
  const handlers: Record<string, (e: unknown) => void> = {};
  const self = { location: { href: "https://app.test/sw.js?v=build42", origin: "https://app.test" }, addEventListener: (t: string, fn: (e: unknown) => void) => (handlers[t] = fn) };
  const cache = { match: async () => undefined, put: async () => undefined };
  const context: Record<string, unknown> = {
    self,
    URL,
    Promise,
    Set,
    JSON,
    Date,
    Object,
    Array,
    caches: { open: async () => cache, keys: async () => [], delete: async () => true, match: async () => undefined },
    fetch: async () => new Response(""),
  };
  // `const` names are not properties of the sandbox's global: copy the ones under test out.
  runInNewContext(`${SOURCE}\n;globalThis.__names = { CACHE, DB_NAME, DB_VERSION, QUEUE, META };`, context);
  Object.assign(context, context.__names as object);
  return { handlers, context, self };
}

function fetchEvent(url: string, init: { method?: string; mode?: string } = {}) {
  let responded = false;
  return {
    event: { request: { url, method: init.method ?? "GET", mode: init.mode ?? "no-cors" }, respondWith: () => (responded = true) },
    responded: () => responded,
  };
}

describe("the service worker", () => {
  const { handlers, context, self: self_ } = load();
  const answers = (url: string, init?: { method?: string; mode?: string }) => {
    const f = fetchEvent(url, init);
    handlers.fetch!(f.event);
    return f.responded();
  };

  it("has one cache per build", () => {
    expect(context.CACHE).toBe("sa-shell-build42");
  });

  it("answers only static build files from the cache, and app navigations with the offline page as a fallback", () => {
    expect(answers("https://app.test/_next/static/chunks/main-abc.js")).toBe(true);
    expect(answers("https://app.test/icons/icon-192.png")).toBe(true);
    expect(answers("https://app.test/manifest.webmanifest")).toBe(true);
    expect(answers("https://app.test/app/close", { mode: "navigate" })).toBe(true);
    expect(answers("https://app.test/offline", { mode: "navigate" })).toBe(true);
  });

  it("never touches signed-in data, private photos, the admin, posts or other sites", () => {
    expect(answers("https://app.test/files/0123456789abcdef0123456789abcdef")).toBe(false);
    expect(answers("https://app.test/files/0123456789abcdef0123456789abcdef", { mode: "navigate" })).toBe(false);
    expect(answers("https://app.test/app/close")).toBe(false); // a client-side (RSC) fetch of a signed-in page
    expect(answers("https://app.test/app/statement?rep=ahmed")).toBe(false);
    expect(answers("https://app.test/admin", { mode: "navigate" })).toBe(false);
    expect(answers("https://app.test/api/cron/daily")).toBe(false);
    expect(answers("https://app.test/app/close/sync", { method: "POST" })).toBe(false);
    expect(answers("https://app.test/_next/static/chunks/main-abc.js", { method: "POST" })).toBe(false);
    expect(answers("https://cdn.example/_next/static/chunks/x.js")).toBe(false);
    expect(answers("https://app.test/signin", { mode: "navigate" })).toBe(false);
  });

  it("opens the page's offline database by the same names and sends to the same endpoint", () => {
    expect([context.DB_NAME, context.DB_VERSION, context.QUEUE, context.META]).toEqual([DB_NAME, DB_VERSION, QUEUE, META]);
    expect(SOURCE).toContain(`fetch("${SYNC_URL}"`);
    expect(SOURCE).toContain(`"x-requested-with": "${SYNC_HEADER}"`);
  });

  it("reads the server's answer exactly like the page does", () => {
    const item = { id: "k", userKey: "u", date: "2026-11-14", createdAt: 0, kind: "manual", fields: [], base: null, photos: [], status: "pending", errors: {}, attempts: 0 } as QueuedClose;
    const cases: [number, unknown][] = [
      [200, { result: "synced" }],
      [200, { result: "duplicate" }],
      [200, { result: "attention", errors: { date: "future" } }],
      [200, { result: "attention", errors: "x" }],
      [400, { result: "bad_request" }],
      [401, { result: "signed_out" }],
      [409, { result: "wrong_user" }],
      [500, null],
    ];
    const settleResponse = context.settleResponse as (s: number, b: unknown) => { action: string; errors?: unknown };
    for (const [status, body] of cases) {
      const page = settle(item, { status, body });
      const worker = settleResponse(status, body);
      const pageAction = page.remove ? "remove" : page.outcome === "attention" ? "attention" : "wait";
      expect(worker.action).toBe(pageAction);
      if (!page.remove && page.outcome === "attention") expect(JSON.parse(JSON.stringify(worker.errors))).toEqual(page.item.errors);
    }
  });

  it("a notification opens only a path inside the app", () => {
    const safe = context.safeAppPath as (u: unknown) => string;
    expect(safe("/app/close?date=2026-11-12")).toBe("/app/close?date=2026-11-12");
    expect(safe("/app")).toBe("/app");
    for (const bad of ["https://evil.test/app", "//evil.test/app", "/admin", "/application", "javascript:alert(1)", 5, null]) expect(safe(bad)).toBe("/app");
  });

  it("shows the push's generic title and body with the app's icon; an empty push shows nothing", async () => {
    const shown: unknown[] = [];
    (self_ as { registration?: unknown }).registration = { showNotification: async (title: string, o: unknown) => void shown.push({ title, ...(o as object) }) };
    const waits: Promise<unknown>[] = [];
    const push = (data: unknown) => handlers.push!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    push({ title: "Close the day", body: "Today's close is not recorded yet.", url: "https://evil.test", tag: "closeReminder" });
    push({});
    await Promise.all(waits);
    expect(JSON.parse(JSON.stringify(shown))).toEqual([{ title: "Close the day", body: "Today's close is not recorded yet.", icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", tag: "closeReminder", data: { url: "/app" } }]);
  });
});
