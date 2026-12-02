import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import type { Ctx } from "@/server/ctx";
import type { Role } from "@/server/auth/roles";
import { userKeyOf } from "@/server/auth/user-key";
import { getClose } from "@/server/repos/closes";
import { CLOSE_SYNC_HEADER, handleCloseSyncPost } from "./close-sync";

let db: Db;
let seed: SeedResult;
const TODAY = "2026-11-14";
const KEY = "0b8f8f0e-2f6c-4f43-9a4e-2f1f0a3c9d11";

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const as = (userId: string, role: Role = "rep", companyId = seed.companyId): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const ahmed = () => as(seed.repId);

function request(body: unknown, headers: Record<string, string> = {}): Request {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("http://app.test/app/close/sync", {
    method: "POST",
    body: text,
    headers: {
      origin: "http://app.test",
      host: "app.test",
      "content-type": "application/json",
      "content-length": String(new TextEncoder().encode(text).byteLength),
      "x-requested-with": CLOSE_SYNC_HEADER,
      ...headers,
    },
  });
}

const body = (o: Record<string, unknown> = {}) => ({
  key: KEY,
  userKey: userKeyOf(ahmed()),
  base: null,
  fields: [
    ["date", TODAY],
    ["line.bev", "130"],
    ["line.food", "7000"],
  ],
  ...o,
});

const send = async (ctx: Ctx | null, b: unknown, headers?: Record<string, string>) => {
  const res = await handleCloseSyncPost(request(b, headers), ctx, { today: TODAY });
  return { status: res.status, json: (await res.json()) as Record<string, unknown>, cache: res.headers.get("cache-control") };
};

describe("POST /app/close/sync: a close from the phone's queue", () => {
  it("is saved through the normal close checks, once; a retry answers duplicate", async () => {
    const first = await send(ahmed(), body());
    expect(first).toEqual({ status: 200, json: { result: "synced" }, cache: "no-store" });
    expect((await getClose(ahmed(), TODAY))?.lines.bev).toBe(130);
    expect((await send(ahmed(), body())).json).toEqual({ result: "duplicate" });
  });

  it("a figure the server refuses, a stale day or a closed date comes back as needing the rep's attention, with the field codes", async () => {
    expect((await send(ahmed(), body({ fields: [["date", TODAY], ["line.bev", "abc"], ["line.food", "1"]] }))).json).toEqual({
      result: "attention",
      errors: { "line.bev": "invalid" },
    });
    expect((await send(ahmed(), body({ fields: [["date", "2026-11-12"], ["line.bev", "1"], ["line.food", "1"]] }))).json).toEqual({
      result: "attention",
      errors: { stale: "changed" },
    });
    expect((await send(ahmed(), body({ fields: [["date", "2026-11-20"], ["line.bev", "1"], ["line.food", "1"]] }))).json).toEqual({
      result: "attention",
      errors: { date: "future" },
    });
  });

  it("no session: 401 and nothing saved; an admin or owner session: 401", async () => {
    expect((await send(null, body())).status).toBe(401);
    expect((await send(as(seed.adminId, "admin"), body())).status).toBe(401);
    expect(await getClose(ahmed(), TODAY)).toBeNull();
  });

  it("a close queued by another rep on this phone is never saved under this session", async () => {
    const r = await send(as("khaled"), body());
    expect(r).toMatchObject({ status: 409, json: { result: "wrong_user" } });
    expect(await getClose(as("khaled"), TODAY)).toBeNull();
  });

  it("cross-site or oversized requests and malformed bodies are refused", async () => {
    expect((await send(ahmed(), body(), { origin: "http://evil.test" })).status).toBe(403);
    expect((await send(ahmed(), body(), { "x-requested-with": "x" })).status).toBe(403);
    expect((await send(ahmed(), "{not json")).status).toBe(400);
    expect((await send(ahmed(), body({ key: "short" }))).status).toBe(400);
    expect((await send(ahmed(), body({ fields: [["date", TODAY], ["line.bev", 5]] }))).status).toBe(400);
    expect((await send(ahmed(), body({ fields: Array.from({ length: 500 }, (_, i) => [`x${i}`, "1"]) }))).status).toBe(400);
    expect((await send(ahmed(), body({ base: 12 }))).status).toBe(400);
    expect(await getClose(ahmed(), TODAY)).toBeNull();
  });

  it("an AI receipt or report names in a queued copy are ignored: a queued close is always a typed one", async () => {
    const r = await send(ahmed(), body({ fields: [["date", TODAY], ["line.bev", "130"], ["line.food", "1"], ["draftId", "a".repeat(32)], ["unmatched", "x"]] }));
    expect(r.json).toEqual({ result: "synced" });
    expect((await getClose(ahmed(), TODAY))?.lines.bev).toBe(130);
  });
});
