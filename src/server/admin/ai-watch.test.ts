import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { parseOrder, providerOrder, readAiConfig } from "@/server/ai/config";
import { getProviders } from "@/server/ai/providers";
import type { Ctx } from "@/server/ctx";
import { getAiUsage } from "./ai-usage";
import { aiWarnings } from "./ai-watch";

// Plan 4 E3: the quota watch and the provider order switch.

const zero = { vision: 0, stt: 0, chat: 0 };
const quiet = { vision: { requests: 0, busy: 0 }, stt: { requests: 0, busy: 0 }, chat: { requests: 0, busy: 0 } };
const first = { vision: "gemini", stt: "groq", chat: "gemini" } as const;
const limits = { vision: 400, stt: 600, chat: 800 };

describe("aiWarnings", () => {
  it("none below 80% of the day limit and with few or healthy requests", () => {
    expect(aiWarnings({ globalUsed: { vision: 319, stt: 0, chat: 0 }, globalDay: limits, hour: quiet, firstProvider: first })).toEqual([]);
    expect(aiWarnings({ globalUsed: zero, globalDay: limits, hour: { ...quiet, vision: { requests: 4, busy: 4 } }, firstProvider: first })).toEqual([]);
    expect(aiWarnings({ globalUsed: zero, globalDay: limits, hour: { ...quiet, vision: { requests: 10, busy: 2 } }, firstProvider: first })).toEqual([]);
  });
  it("day: from 80% of the deployment's own limit; a 0 limit (job switched off) never warns", () => {
    expect(aiWarnings({ globalUsed: { vision: 320, stt: 0, chat: 0 }, globalDay: limits, hour: quiet, firstProvider: first })).toEqual([{ kind: "vision", type: "day", pct: 80 }]);
    expect(aiWarnings({ globalUsed: { vision: 999, stt: 0, chat: 0 }, globalDay: limits, hour: quiet, firstProvider: first })[0]).toMatchObject({ pct: 100 });
    expect(aiWarnings({ globalUsed: zero, globalDay: { ...limits, stt: 0 }, hour: quiet, firstProvider: first })).toEqual([]);
  });
  it("busy: above 20% of at least 5 requests in the hour, naming the first provider", () => {
    expect(aiWarnings({ globalUsed: zero, globalDay: limits, hour: { ...quiet, stt: { requests: 10, busy: 3 } }, firstProvider: first })).toEqual([
      { kind: "stt", type: "busy", pct: 30, requests: 10, provider: "groq" },
    ]);
  });
});

describe("provider order variables", () => {
  it("unset or nothing valid: the default order, and the config is unchanged", () => {
    expect(readAiConfig({})).not.toHaveProperty("order");
    expect(readAiConfig({ AI_VISION_ORDER: "groq, nope" })).not.toHaveProperty("order");
    expect(providerOrder("vision")).toEqual(["gemini", "openrouter"]);
    expect(providerOrder("stt")).toEqual(["groq", "gemini"]);
  });
  it("puts the listed providers first; the rest keep their default order after them", () => {
    const c = readAiConfig({ AI_VISION_ORDER: " OpenRouter ", AI_STT_ORDER: "gemini,groq,gemini", AI_CHAT_ORDER: "openrouter,gemini" });
    expect(providerOrder("vision", c.order)).toEqual(["openrouter", "gemini"]);
    expect(providerOrder("stt", c.order)).toEqual(["gemini", "groq"]);
    expect(providerOrder("chat", c.order)).toEqual(["openrouter", "gemini"]);
    expect(parseOrder("stt", "openrouter")).toEqual([]);
    expect(parseOrder("vision", "x".repeat(101))).toEqual([]);
  });
  it("getProviders follows the order (only providers with a key and a model)", () => {
    const env = { GEMINI_API_KEY: "g", GROQ_API_KEY: "q", OPENROUTER_API_KEY: "o" };
    expect(getProviders("vision", readAiConfig(env)).map((p) => p.name)).toEqual(["gemini", "openrouter"]);
    expect(getProviders("vision", readAiConfig({ ...env, AI_VISION_ORDER: "openrouter" })).map((p) => p.name)).toEqual(["openrouter", "gemini"]);
    expect(getProviders("stt", readAiConfig({ ...env, AI_STT_ORDER: "gemini" })).map((p) => p.name)).toEqual(["gemini", "groq"]);
  });
});

describe("getAiUsage watch", () => {
  let db: Db;
  let seed: SeedResult;
  beforeEach(async () => {
    db = await createTestDb();
    seed = await seedDemo(db);
  });
  const NOW = new Date("2026-11-14T10:00:00Z");
  const admin = (): Ctx => ({ db, companyId: seed.companyId, userId: seed.adminId, role: "admin", locale: "ar", timeZone: "Asia/Riyadh" });
  const row = (i: number, outcome: "ok" | "provider_error" | "rate_limited" | "rejected", extra: Partial<typeof s.aiUsage.$inferInsert> = {}) => ({
    id: `u${i}`, companyId: seed.companyId, userId: seed.repId, kind: "vision" as const, feature: "close_photo" as const, provider: "gemini", model: null,
    outcome, attempts: 1, fallback: false, latencyMs: 5, createdAt: new Date(NOW.getTime() - 10 * 60 * 1000), ...extra,
  });

  it("warns on the deployment's day counter and on busy answers in the last hour; old and refused rows do not count", async () => {
    const config = readAiConfig({ AI_GLOBAL_DAY_VISION: "100", AI_VISION_ORDER: "openrouter" });
    await db.insert(s.aiCounters).values({ scope: "global", bucket: "2026-11-14", kind: "vision", companyId: null, count: 85 });
    await db.insert(s.aiUsage).values([
      row(1, "ok"), row(2, "ok"), row(3, "ok", { fallback: true }), row(4, "provider_error"), row(5, "rate_limited"), row(6, "ok"),
      row(7, "rejected"), row(8, "rejected"),
      // two hours ago: not in the hour
      row(9, "provider_error", { createdAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000) }),
    ]);
    const r = await getAiUsage(admin(), { today: "2026-11-14", now: NOW, config });
    expect(r.warnings).toEqual([
      { kind: "vision", type: "day", pct: 85 },
      { kind: "vision", type: "busy", pct: 50, requests: 6, provider: "openrouter" },
    ]);
    expect(r.order.vision).toEqual(["openrouter", "gemini"]);
    // No warning in the default setup with nothing used.
    await db.delete(s.aiUsage);
    await db.delete(s.aiCounters);
    expect((await getAiUsage(admin(), { today: "2026-11-14", now: NOW, config: readAiConfig({}) })).warnings).toEqual([]);
  });
});
