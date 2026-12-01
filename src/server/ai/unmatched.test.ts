import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { Forbidden } from "@/server/auth/roles";
import { saveClose } from "@/server/repos/closes";
import { createDraftReceipt } from "./drafts";
import { getFieldMap, loadRowPatterns, saveFieldMap } from "./field-map";
import { ignoreUnmatched, listUnmatched, mapUnmatched } from "./unmatched";

// Plan 4 D3: report item names the reader could not place, counted on confirm, mapped by the admin.

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  await seedDemo(db);
});

const ctxOf = (userId: string, role: Ctx["role"], companyId = "demo-co"): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const ahmed = () => ctxOf("ahmed", "rep");
const khaled = () => ctxOf("khaled", "rep");
const admin = async () => {
  const [a] = await db.select({ id: s.users.id }).from(s.users).where(eq(s.users.login, "admin@demo.test"));
  return ctxOf(a!.id, "admin");
};

const form = (date: string) => ({
  date,
  lines: { bev: 120, food: 800_000, coll: 2_000_000 },
  focus: {},
  cashSales: 100_000,
  creditSales: 0,
  collections: 0,
  expenses: 0,
  loaded: 0,
  sold: 0,
  returned: 0,
  returns: [],
  note: "",
});

async function confirm(ctx: Ctx, date: string, source: "photo" | "voice" | null, unmatched: string[]) {
  const draftId = source === null ? null : await createDraftReceipt(ctx, { date, source, fileId: null });
  return saveClose(ctx, form(date), { today: "2026-11-14", draftId, unmatched });
}

describe("recording the names on a confirmed photo close", () => {
  it("counts each name once per close, across reps, with no quantity, value or rep stored", async () => {
    expect(await confirm(ahmed(), "2026-11-14", "photo", ["شيبسي ملح", "مياه نوفا"])).toEqual({ ok: true });
    expect(await confirm(khaled(), "2026-11-14", "photo", ["شيبسي  ملح"])).toEqual({ ok: true });
    const list = await listUnmatched(await admin());
    expect(list.map((r) => [r.name, r.seenCount])).toEqual([
      ["شيبسي ملح", 2],
      ["مياه نوفا", 1],
    ]);
    const [row] = await db.select().from(s.aiUnmatchedItems).limit(1);
    expect(Object.keys(row!).sort()).toEqual(["companyId", "id", "lastSeenAt", "lineCode", "name", "nameKey", "seenCount", "status", "updatedAt"]);
  });

  it("a typed close, a voice close or a refused close records nothing", async () => {
    await confirm(ahmed(), "2026-11-14", null, ["شيبسي ملح"]);
    await confirm(ahmed(), "2026-11-12", "voice", ["شيبسي ملح"]);
    const bad = await saveClose(ahmed(), { ...form("2026-11-14"), lines: { bev: -1, food: 0, coll: 0 } }, { today: "2026-11-14", draftId: await createDraftReceipt(ahmed(), { date: "2026-11-14", source: "photo", fileId: null }), unmatched: ["تونة"] });
    expect(bad.ok).toBe(false);
    expect(await listUnmatched(await admin())).toEqual([]);
  });
});

describe("the admin maps or ignores a name in one step", () => {
  it("map: the name becomes a label of the line (the matcher's pattern) and leaves the list", async () => {
    await confirm(ahmed(), "2026-11-14", "photo", ["شيبسي ملح"]);
    const a = await admin();
    const [item] = await listUnmatched(a);
    expect(await mapUnmatched(a, { id: item!.id, lineCode: "bev" })).toEqual({ ok: true });
    expect(await listUnmatched(a)).toEqual([]);
    expect((await getFieldMap(a)).aliases["line:bev"]).toEqual(["شيبسي ملح"]);
    expect(await loadRowPatterns(ahmed())).toContainEqual({ lineCode: "bev", pattern: "شيبسي ملح" });
    // Mapping a second name keeps the first label.
    await confirm(ahmed(), "2026-11-12", "photo", ["شيبسي خل"]);
    const [second] = await listUnmatched(a);
    expect(await mapUnmatched(a, { id: second!.id, lineCode: "bev" })).toEqual({ ok: true });
    expect((await getFieldMap(a)).aliases["line:bev"]).toEqual(["شيبسي ملح", "شيبسي خل"]);
  });

  it("ignore: hidden, and stays hidden when it is seen again", async () => {
    await confirm(ahmed(), "2026-11-14", "photo", ["أكياس"]);
    const a = await admin();
    const [item] = await listUnmatched(a);
    expect(await ignoreUnmatched(a, { id: item!.id })).toEqual({ ok: true });
    await confirm(khaled(), "2026-11-14", "photo", ["أكياس"]);
    expect(await listUnmatched(a)).toEqual([]);
  });

  it("a mapped name seen unmatched again comes back to the list", async () => {
    await confirm(ahmed(), "2026-11-14", "photo", ["شيبسي ملح"]);
    const a = await admin();
    const [item] = await listUnmatched(a);
    await mapUnmatched(a, { id: item!.id, lineCode: "bev" });
    await confirm(khaled(), "2026-11-14", "photo", ["شيبسي ملح"]);
    expect((await listUnmatched(a)).map((r) => r.name)).toEqual(["شيبسي ملح"]);
  });

  it("refuses a full line (8 labels), an unknown or coverage line, another company's item, and non-admins", async () => {
    await confirm(ahmed(), "2026-11-14", "photo", ["شيبسي ملح"]);
    const a = await admin();
    const [item] = await listUnmatched(a);
    const full = Array.from({ length: 8 }, (_, i) => `اسم ${i}`);
    expect(await saveFieldMap(a, { version: 0, aliases: { "line:bev": full } })).toMatchObject({ ok: true });
    expect(await mapUnmatched(a, { id: item!.id, lineCode: "bev" })).toEqual({ ok: false, error: "too_many" });
    expect(await mapUnmatched(a, { id: item!.id, lineCode: "nope" })).toEqual({ ok: false, error: "not_found" });
    expect(await mapUnmatched(a, { id: "missing", lineCode: "food" })).toEqual({ ok: false, error: "not_found" });
    await db.insert(s.users).values({ id: "other-admin", companyId: "other-co", role: "admin", name: "Other", login: "admin@other.test" });
    const other = ctxOf("other-admin", "admin", "other-co");
    expect(await listUnmatched(other)).toEqual([]);
    expect(await ignoreUnmatched(other, { id: item!.id })).toEqual({ ok: false, error: "not_found" });
    await expect(listUnmatched(ahmed())).rejects.toThrow(Forbidden);
    await expect(mapUnmatched(ctxOf("sami", "supervisor"), { id: item!.id, lineCode: "bev" })).rejects.toThrow(Forbidden);
    // Still listed: nothing was changed by the refusals.
    expect((await listUnmatched(a)).map((r) => r.name)).toEqual(["شيبسي ملح"]);
  });
});
