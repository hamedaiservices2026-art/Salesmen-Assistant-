import { describe, expect, it } from "vitest";
import {
  QUEUE_MAX,
  QUEUE_TTL_MS,
  attentionItems,
  enqueue,
  formFields,
  photosFit,
  queuedReturns,
  queuedValues,
  sendable,
  settle,
  validItem,
  visibleItems,
  waitingCount,
  type QueuedClose,
} from "./queue";

const NOW = Date.parse("2026-11-14T18:00:00Z");
const U = "a".repeat(24);
const OTHER = "b".repeat(24);

const item = (o: Partial<QueuedClose> = {}): QueuedClose => ({
  id: "k-0000000000000001",
  userKey: U,
  date: "2026-11-14",
  createdAt: NOW - 60_000,
  kind: "manual",
  fields: [["date", "2026-11-14"], ["line.bev", "130"]],
  base: null,
  photos: [],
  status: "pending",
  errors: {},
  attempts: 0,
  ...o,
});

describe("formFields: what of the close form is kept on the phone", () => {
  it("keeps the typed text fields only: no files, no AI receipt, no report names", () => {
    const f = new File(["x"], "a.jpg");
    expect(
      formFields([
        ["date", "2026-11-14"],
        ["line.bev", "130"],
        ["note", "  late  "],
        ["photo", f],
        ["draftId", "a".repeat(32)],
        ["unmatched", "x"],
      ]),
    ).toEqual([
      ["date", "2026-11-14"],
      ["line.bev", "130"],
      ["note", "  late  "],
    ]);
  });
});

describe("enqueue", () => {
  it("a newer close of the same rep, day and kind replaces the waiting one; others stay", () => {
    const a = item({ id: "k-a-0000000000000" });
    const other = item({ id: "k-o-0000000000000", userKey: OTHER });
    const photos = item({ id: "k-p-0000000000000", kind: "photos" });
    const b = item({ id: "k-b-0000000000000", fields: [["date", "2026-11-14"], ["line.bev", "140"]] });
    const out = enqueue([a, other, photos], b);
    expect(out.ok).toBe(true);
    expect(out.ok && out.items.map((i) => i.id)).toEqual(["k-o-0000000000000", "k-p-0000000000000", "k-b-0000000000000"]);
  });
  it("refuses beyond the limit instead of dropping a rep's close", () => {
    const many = Array.from({ length: QUEUE_MAX }, (_, i) => item({ id: `k-${String(i).padStart(16, "0")}`, date: `2026-10-${String((i % 28) + 1).padStart(2, "0")}`, kind: i % 2 ? "photos" : "manual" }));
    const out = enqueue(many, item({ id: "k-new-00000000000", date: "2026-11-30" }));
    expect(out).toEqual({ ok: false, reason: "full" });
  });
});

describe("what the rep sees and what is sent", () => {
  const items = [
    item({ id: "k-1-0000000000000", createdAt: NOW - 3000 }),
    item({ id: "k-2-0000000000000", createdAt: NOW - 5000, date: "2026-11-12" }),
    item({ id: "k-3-0000000000000", kind: "photos", date: "2026-11-11" }),
    item({ id: "k-4-0000000000000", status: "attention", errors: { stale: "changed" }, date: "2026-11-10" }),
    item({ id: "k-5-0000000000000", userKey: OTHER }),
    item({ id: "k-6-0000000000000", createdAt: NOW - QUEUE_TTL_MS - 1, date: "2026-10-01" }),
  ];
  it("only this rep's items that are not past 14 days", () => {
    expect(visibleItems(items, U, NOW).map((i) => i.id)).toEqual(["k-1-0000000000000", "k-2-0000000000000", "k-3-0000000000000", "k-4-0000000000000"]);
  });
  it("waiting = typed closes not yet sent plus photos waiting to be read; attention separately", () => {
    expect(waitingCount(items, U, NOW)).toBe(3);
    expect(attentionItems(items, U, NOW).map((i) => i.id)).toEqual(["k-4-0000000000000"]);
  });
  it("only typed, pending closes are sent, oldest first; photos wait for the rep to read them", () => {
    expect(sendable(items, U, NOW).map((i) => i.id)).toEqual(["k-2-0000000000000", "k-1-0000000000000"]);
  });
});

describe("settle: the server's answer to one queued close", () => {
  it("synced or duplicate: removed from the phone", () => {
    expect(settle(item(), { status: 200, body: { result: "synced" } })).toEqual({ remove: true, outcome: "synced" });
    expect(settle(item(), { status: 200, body: { result: "duplicate" } })).toEqual({ remove: true, outcome: "synced" });
  });
  it("refused by the checks: kept, marked for the rep's attention with the codes", () => {
    expect(settle(item(), { status: 200, body: { result: "attention", errors: { "line.bev": "invalid" } } })).toEqual({
      remove: false,
      outcome: "attention",
      item: item({ status: "attention", errors: { "line.bev": "invalid" }, attempts: 1 }),
    });
    expect(settle(item(), { status: 400, body: { result: "bad_request" } })).toMatchObject({ outcome: "attention", item: { errors: { request: "invalid" } } });
  });
  it("no signal, signed out, another rep's session or a server error: kept waiting for the next try", () => {
    for (const r of [null, { status: 401, body: {} }, { status: 409, body: { result: "wrong_user" } }, { status: 500, body: null }, { status: 403, body: {} }]) {
      expect(settle(item(), r)).toEqual({ remove: false, outcome: "waiting", item: item({ attempts: 1 }) });
    }
  });
  it("an attention answer without readable codes still marks the item", () => {
    expect(settle(item(), { status: 200, body: { result: "attention", errors: "x" } })).toMatchObject({ outcome: "attention", item: { errors: { request: "invalid" } } });
  });
});

describe("validItem: what comes back from the phone's storage", () => {
  it("accepts a well-formed item and refuses anything else", () => {
    expect(validItem(item())).toBe(true);
    expect(validItem(item({ kind: "photos", photos: [{}] }))).toBe(true);
    for (const bad of [null, 1, {}, { ...item(), id: 3 }, { ...item(), kind: "x" }, { ...item(), fields: [["a", 1]] }, { ...item(), status: "sent" }, { ...item(), date: "14/11" }]) {
      expect(validItem(bad)).toBe(false);
    }
  });
});

describe("photosFit", () => {
  it("at most 6 photos, each and all within the byte budget", () => {
    expect(photosFit([100, 200])).toBe("ok");
    expect(photosFit(Array(7).fill(1))).toBe("too_many");
    expect(photosFit([5 * 1024 * 1024])).toBe("too_large");
    expect(photosFit([1], 40 * 1024 * 1024)).toBe("too_large");
  });
});

describe("filling the close form again from a queued close", () => {
  const fields: [string, string][] = [
    ["date", "2026-11-14"],
    ["line.bev", "130"],
    ["focus.cola", "4"],
    ["cashSales", "500"],
    ["loaded", "10"],
    ["ret.2.description", "Cola"],
    ["ret.2.quantity", "3"],
    ["ret.2.reason", "damaged"],
    ["ret.0.description", "Juice"],
    ["ret.0.photos", "a,b"],
    ["evil", "x"],
  ];
  it("amount fields only", () => {
    expect(queuedValues(fields)).toEqual({ "line.bev": "130", "focus.cola": "4", cashSales: "500", loaded: "10" });
  });
  it("returns in order with their photo ids", () => {
    expect(queuedReturns(fields)).toEqual([
      { description: "Juice", quantity: "", reason: "expired", photos: ["a", "b"] },
      { description: "Cola", quantity: "3", reason: "damaged", photos: [] },
    ]);
  });
});
