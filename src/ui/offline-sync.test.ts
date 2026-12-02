import { describe, expect, it } from "vitest";
import type { QueuedClose } from "@/domain/offline/queue";
import { memoryStore, syncQueue } from "./offline-sync";

const NOW = Date.parse("2026-11-14T18:00:00Z");
const U = "a".repeat(24);
const item = (id: string, o: Partial<QueuedClose> = {}): QueuedClose => ({
  id,
  userKey: U,
  date: "2026-11-14",
  createdAt: NOW - 1000,
  kind: "manual",
  fields: [["date", "2026-11-14"], ["line.bev", "130"]],
  base: null,
  photos: [],
  status: "pending",
  errors: {},
  attempts: 0,
  ...o,
});

type Call = { url: string; init: RequestInit };
function fakeFetch(answers: (body: Record<string, unknown>) => { status: number; body: unknown } | "network") {
  const calls: Call[] = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const a = answers(JSON.parse(String(init.body)));
    if (a === "network") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  };
  return { fn, calls };
}

describe("syncQueue", () => {
  it("sends this rep's typed closes oldest first with the key, the version seen and the fields; removes the synced ones", async () => {
    const store = memoryStore([
      item("k-new-00000000000", { createdAt: NOW - 10, date: "2026-11-14" }),
      item("k-old-00000000000", { createdAt: NOW - 500, date: "2026-11-12", base: "2026-11-12T10:00:00.000Z" }),
      item("k-pho-00000000000", { kind: "photos", date: "2026-11-11" }),
      item("k-oth-00000000000", { userKey: "b".repeat(24) }),
    ]);
    const f = fakeFetch(() => ({ status: 200, body: { result: "synced" } }));
    const r = await syncQueue(store, U, { fetch: f.fn, now: () => NOW });
    expect(r).toEqual({ synced: ["2026-11-12", "2026-11-14"], attention: [], stopped: false });
    expect(f.calls.map((c) => JSON.parse(String(c.init.body)).key)).toEqual(["k-old-00000000000", "k-new-00000000000"]);
    const first = f.calls[0]!;
    expect(first.url).toBe("/app/close/sync");
    expect(first.init).toMatchObject({ method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-requested-with": "close-queue" } });
    expect(JSON.parse(String(first.init.body))).toEqual({ key: "k-old-00000000000", userKey: U, base: "2026-11-12T10:00:00.000Z", fields: [["date", "2026-11-14"], ["line.bev", "130"]] });
    expect((await store.all()).map((i) => i.id).sort()).toEqual(["k-oth-00000000000", "k-pho-00000000000"]);
  });

  it("a refused close stays for the rep, marked; the others still go", async () => {
    const store = memoryStore([item("k-bad-00000000000", { createdAt: NOW - 50 }), item("k-ok-000000000000", { date: "2026-11-12" })]);
    const f = fakeFetch((b) => (b.key === "k-bad-00000000000" ? { status: 200, body: { result: "attention", errors: { date: "future" } } } : { status: 200, body: { result: "synced" } }));
    const r = await syncQueue(store, U, { fetch: f.fn, now: () => NOW });
    expect(r).toEqual({ synced: ["2026-11-12"], attention: ["2026-11-14"], stopped: false });
    expect(await store.all()).toEqual([item("k-bad-00000000000", { createdAt: NOW - 50, status: "attention", errors: { date: "future" }, attempts: 1 })]);
  });

  it("no signal: stops at the first failure and keeps everything", async () => {
    const store = memoryStore([item("k-1-0000000000000", { createdAt: NOW - 9 }), item("k-2-0000000000000", { date: "2026-11-12" })]);
    const f = fakeFetch(() => "network");
    const r = await syncQueue(store, U, { fetch: f.fn, now: () => NOW });
    expect(r).toEqual({ synced: [], attention: [], stopped: true });
    expect(f.calls).toHaveLength(1);
    expect((await store.all()).map((i) => i.status)).toEqual(["pending", "pending"]);
  });

  it("signed out (401): stops and keeps the closes for when he signs in again", async () => {
    const store = memoryStore([item("k-1-0000000000000")]);
    const r = await syncQueue(store, U, { fetch: fakeFetch(() => ({ status: 401, body: { result: "signed_out" } })).fn, now: () => NOW });
    expect(r.stopped).toBe(true);
    expect(await store.all()).toHaveLength(1);
  });

  it("drops what is past 14 days, and runs once at a time", async () => {
    const store = memoryStore([item("k-old-00000000000", { createdAt: NOW - 15 * 24 * 3_600_000 })]);
    const slow = fakeFetch(() => ({ status: 200, body: { result: "synced" } }));
    const [a, b] = await Promise.all([syncQueue(store, U, { fetch: slow.fn, now: () => NOW }), syncQueue(store, U, { fetch: slow.fn, now: () => NOW })]);
    expect([a, b]).toContainEqual({ synced: [], attention: [], stopped: false });
    expect(await store.all()).toEqual([]);
    expect(slow.calls).toHaveLength(0);
  });

  it("a storage failure never throws into the page", async () => {
    const broken = { all: async () => { throw new Error("blocked"); }, put: async () => false, remove: async () => undefined };
    expect(await syncQueue(broken, U, { fetch: fakeFetch(() => "network").fn, now: () => NOW })).toEqual({ synced: [], attention: [], stopped: true });
  });
});
