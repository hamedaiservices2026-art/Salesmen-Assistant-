import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/db/testing";
import { seedDemo } from "@/db/seed";
import type { Db } from "@/db/client";
import type { Ctx } from "@/server/ctx";
import { handleDailyCron } from "./cron";
import type { PushSender } from "./send";
import { saveSubscription } from "./subscriptions";

let db: Db;
const SECRET = "cron-secret-0123456789abcdef";
const VAPID = { VAPID_PUBLIC_KEY: "B" + "A".repeat(86), VAPID_PRIVATE_KEY: "c".repeat(43), VAPID_SUBJECT: "mailto:ops@example.test" };

beforeEach(async () => {
  db = await createTestDb();
  const seed = await seedDemo(db);
  const ahmed: Ctx = { db, companyId: seed.companyId, userId: seed.repId, role: "rep", locale: "ar", timeZone: "Asia/Riyadh" };
  await saveSubscription(ahmed, { endpoint: "https://push.example.test/send/a", keys: { p256dh: "B" + "x".repeat(86), auth: "a".repeat(22) } });
});

function fake() {
  const sent: string[] = [];
  const sender: PushSender = { send: async (_t, payload) => (sent.push(payload), { ok: true }) };
  return { sender, sent };
}
const call = (auth: string | null, env: Record<string, string>, sender: PushSender, query = "") =>
  handleDailyCron(new Request(`http://app.test/api/cron/daily${query}`, { headers: auth ? { authorization: auth } : {} }), {
    db,
    env,
    sender,
    today: () => "2026-11-14",
  });

describe("GET /api/cron/daily", () => {
  it("refuses without the exact bearer secret, and always when CRON_SECRET is not set", async () => {
    const f = fake();
    for (const auth of [null, "Bearer nope", SECRET]) expect((await call(auth, { CRON_SECRET: SECRET, ...VAPID }, f.sender)).status).toBe(401);
    expect((await call(`Bearer ${SECRET}`, { ...VAPID }, f.sender)).status).toBe(401);
    expect(f.sent).toEqual([]);
  });

  it("with the secret: the morning run sends and sweeps; counts only in the answer", async () => {
    const f = fake();
    const res = await call(`Bearer ${SECRET}`, { CRON_SECRET: SECRET, ...VAPID }, f.sender);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ run: "morning", push: { notifications: 1, sent: 1 }, maintenance: { files: 0 } });
    expect(f.sent).toHaveLength(1);
  });

  it("push is off (and invisible) when the VAPID keys are not set; the sweep still runs", async () => {
    const f = fake();
    const body = (await (await call(`Bearer ${SECRET}`, { CRON_SECRET: SECRET }, f.sender)).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ run: "morning", push: "off" });
    expect(f.sent).toEqual([]);
  });

  it("?run=reminder sends the evening reminder and skips the sweep", async () => {
    const f = fake();
    const body = (await (await call(`Bearer ${SECRET}`, { CRON_SECRET: SECRET, ...VAPID }, f.sender, "?run=reminder")).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ run: "reminder", maintenance: null, push: { notifications: 1 } });
    expect(JSON.parse(f.sent[0]!)).toMatchObject({ tag: "closeReminder", url: "/app/close" });
  });
});
