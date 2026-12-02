import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { Forbidden, type Role } from "@/server/auth/roles";
import { runDailyPush } from "./daily";
import { pushMessage } from "./messages";
import type { PushSender, PushTarget, SendResult } from "./send";
import { DEFAULT_PREFS, SUBSCRIPTIONS_PER_USER, getPushPrefs, removeSubscription, saveSubscription, setPushPrefs } from "./subscriptions";

let db: Db;
let seed: SeedResult;

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const as = (userId: string, role: Role = "rep", companyId = seed.companyId): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const P256 = "B" + "x".repeat(86);
const AUTH = "a".repeat(22);
const sub = (n: string) => ({ endpoint: `https://push.example.test/send/${n}`, keys: { p256dh: P256, auth: AUTH } });

/** A fake push service: records what it was asked to send; `answer` decides each result. No network. */
function fakeSender(answer: (t: PushTarget) => SendResult = () => ({ ok: true })) {
  const sent: { endpoint: string; payload: Record<string, unknown> }[] = [];
  const sender: PushSender = {
    async send(t, payload) {
      sent.push({ endpoint: t.endpoint, payload: JSON.parse(payload) as Record<string, unknown> });
      return answer(t);
    },
  };
  return { sender, sent };
}

const endpoints = async () => (await db.select({ e: s.pushSubscriptions.endpoint, u: s.pushSubscriptions.userId }).from(s.pushSubscriptions)).map((r) => `${r.u}:${r.e.split("/").at(-1)}`).sort();

describe("subscriptions and preferences", () => {
  it("a rep or supervisor stores his own subscription; the same endpoint again updates it", async () => {
    expect(await saveSubscription(as("ahmed"), sub("a1"))).toEqual({ ok: true });
    expect(await saveSubscription(as("ahmed"), sub("a1"))).toEqual({ ok: true });
    expect(await saveSubscription(as(seed.supervisorId, "supervisor"), sub("s1"))).toEqual({ ok: true });
    expect(await endpoints()).toEqual(["ahmed:a1", "sami:s1"]);
  });

  it("a phone handed to another rep follows whoever subscribed last", async () => {
    await saveSubscription(as("ahmed"), sub("phone"));
    await saveSubscription(as("khaled"), sub("phone"));
    expect(await endpoints()).toEqual(["khaled:phone"]);
  });

  it("refuses malformed input, an admin, and a context reading on someone's behalf", async () => {
    for (const bad of [null, {}, { endpoint: "http://push.example.test/x", keys: { p256dh: P256, auth: AUTH } }, { ...sub("x"), keys: { p256dh: "short", auth: AUTH } }, { endpoint: "javascript:alert(1)", keys: sub("x").keys }]) {
      expect(await saveSubscription(as("ahmed"), bad)).toEqual({ ok: false, error: "invalid" });
    }
    await expect(saveSubscription(as(seed.adminId, "admin"), sub("x"))).rejects.toBeInstanceOf(Forbidden);
    await expect(saveSubscription({ ...as("ahmed"), actingFor: "supervisor" }, sub("x"))).rejects.toBeInstanceOf(Forbidden);
    expect(await endpoints()).toEqual([]);
  });

  it("keeps at most a few devices per user, dropping the oldest", async () => {
    for (let i = 0; i < SUBSCRIPTIONS_PER_USER + 2; i++) await saveSubscription(as("ahmed"), sub(`d${i}`));
    expect((await endpoints()).length).toBe(SUBSCRIPTIONS_PER_USER);
    expect(await endpoints()).not.toContain("ahmed:d0");
  });

  it("removing touches only the caller's own subscription", async () => {
    await saveSubscription(as("ahmed"), sub("a1"));
    await removeSubscription(as("khaled"), sub("a1").endpoint);
    expect(await endpoints()).toEqual(["ahmed:a1"]);
    await removeSubscription(as("ahmed"), sub("a1").endpoint);
    expect(await endpoints()).toEqual([]);
  });

  it("preferences default to all on, are saved per user, and never leak to another company", async () => {
    expect(await getPushPrefs(as("ahmed"))).toEqual(DEFAULT_PREFS);
    await setPushPrefs(as("ahmed"), { closeReminder: false, teamAlert: true, morningBrief: false });
    expect(await getPushPrefs(as("ahmed"))).toEqual({ closeReminder: false, teamAlert: true, morningBrief: false });
    expect(await getPushPrefs(as("khaled"))).toEqual(DEFAULT_PREFS);
    expect(await getPushPrefs(as("ahmed", "rep", "other-co"))).toEqual(DEFAULT_PREFS);
  });
});

describe("the daily run (fake push service, no network)", () => {
  // Saturday 14 Nov 2026 sells; the last selling day before it is Thursday 12 Nov (13th is Friday).
  const today = () => "2026-11-14";

  it("morning: the brief to everyone subscribed, 'not closed' to a rep who missed the last selling day, and the supervisor's team alert", async () => {
    await saveSubscription(as("ahmed"), sub("ahmed"));
    await saveSubscription(as("omar"), sub("omar"));
    await saveSubscription(as(seed.supervisorId, "supervisor"), sub("sami"));
    // Omar (not in Sami's team) misses the 12th; Ahmed closed it.
    await db.delete(s.closeLines).where(eq(s.closeLines.closeId, "close-omar-2026-11-12"));
    await db.delete(s.dailyCloses).where(eq(s.dailyCloses.id, "close-omar-2026-11-12"));
    const { sender, sent } = fakeSender();
    const r = await runDailyPush(db, { run: "morning", sender, today });
    const got = sent.map((x) => `${String(x.endpoint).split("/").at(-1)}:${x.payload.tag}`).sort();
    expect(got).toEqual(["ahmed:morningBrief", "omar:closeMissed", "omar:morningBrief", "sami:morningBrief"]);
    expect(r).toMatchObject({ notifications: 4, sent: 4, failed: 0, removed: 0 });
    expect(sent.find((x) => x.payload.tag === "closeMissed")!.payload.url).toBe("/app/close?date=2026-11-12");

    // Khaled (in Sami's team) misses the 12th: Sami is told, with no name in it.
    await db.delete(s.closeLines).where(eq(s.closeLines.closeId, "close-khaled-2026-11-12"));
    await db.delete(s.dailyCloses).where(eq(s.dailyCloses.id, "close-khaled-2026-11-12"));
    const second = fakeSender();
    await runDailyPush(db, { run: "morning", sender: second.sender, today });
    const alert = second.sent.find((x) => x.payload.tag === "teamAlert")!;
    expect(alert.endpoint).toMatch(/sami$/);
    expect(alert.payload).toEqual({ ...pushMessage("teamAlert", "ar"), url: "/app/team", tag: "teamAlert" });
  });

  it("payloads are generic, in the user's language: never a name or a figure", async () => {
    await db.update(s.users).set({ locale: "en" }).where(eq(s.users.id, "ahmed"));
    await saveSubscription(as("ahmed"), sub("ahmed"));
    const { sender, sent } = fakeSender();
    await runDailyPush(db, { run: "morning", sender, today });
    expect(sent[0]!.payload).toEqual({ title: "Good morning", body: pushMessage("morningBrief", "en").body, url: "/app", tag: "morningBrief" });
    const text = JSON.stringify(sent.map((x) => x.payload));
    for (const secret of ["أحمد", "ahmed", "1,140", "Demo Distribution"]) expect(text).not.toContain(secret);
  });

  it("respects each user's switches", async () => {
    await saveSubscription(as("omar"), sub("omar"));
    await setPushPrefs(as("omar"), { closeReminder: false, teamAlert: true, morningBrief: false });
    await db.delete(s.closeLines).where(eq(s.closeLines.closeId, "close-omar-2026-11-12"));
    await db.delete(s.dailyCloses).where(eq(s.dailyCloses.id, "close-omar-2026-11-12"));
    const { sender, sent } = fakeSender();
    expect((await runDailyPush(db, { run: "morning", sender, today })).notifications).toBe(0);
    expect(sent).toEqual([]);
  });

  it("evening reminder (external trigger): only reps who have not closed today, on a selling day", async () => {
    await saveSubscription(as("ahmed"), sub("ahmed"));
    await saveSubscription(as("khaled"), sub("khaled"));
    await saveSubscription(as("yousef"), sub("yousef")); // never closed: a new rep is not chased
    await saveSubscription(as(seed.supervisorId, "supervisor"), sub("sami"));
    await db.insert(s.dailyCloses).values({ id: "k14", companyId: seed.companyId, userId: "khaled", date: "2026-11-14", status: "confirmed" });
    const { sender, sent } = fakeSender();
    await runDailyPush(db, { run: "reminder", sender, today });
    expect(sent.map((x) => `${String(x.endpoint).split("/").at(-1)}:${x.payload.tag}`)).toEqual(["ahmed:closeReminder"]);
    const friday = fakeSender();
    await runDailyPush(db, { run: "reminder", sender: friday.sender, today: () => "2026-11-13" });
    expect(friday.sent).toEqual([]);
  });

  it("a subscription the push service says is gone is deleted; other failures never stop the run", async () => {
    await saveSubscription(as("ahmed"), sub("gone"));
    await saveSubscription(as("khaled"), sub("flaky"));
    await saveSubscription(as("omar"), sub("ok"));
    const { sender } = fakeSender((t) => (t.endpoint.endsWith("gone") ? { ok: false, status: 410 } : t.endpoint.endsWith("flaky") ? { ok: false, status: 500 } : { ok: true }));
    const r = await runDailyPush(db, { run: "morning", sender, today });
    expect(r).toMatchObject({ sent: 1, failed: 2, removed: 1 });
    expect(await endpoints()).toEqual(["khaled:flaky", "omar:ok"]);
    const throwing: PushSender = { send: async () => { throw new Error("network"); } };
    await expect(runDailyPush(db, { run: "morning", sender: throwing, today })).resolves.toMatchObject({ failed: 2, sent: 0 });
  });

  it("an inactive user gets nothing", async () => {
    await saveSubscription(as("ahmed"), sub("ahmed"));
    await db.update(s.users).set({ active: false }).where(eq(s.users.id, "ahmed"));
    const { sender, sent } = fakeSender();
    await runDailyPush(db, { run: "morning", sender, today });
    expect(sent).toEqual([]);
  });
});
