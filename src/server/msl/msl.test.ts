import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { DEMO_MSL_FILE, demoMslGrid, seedDemoMsl } from "@/db/demo-msl";
import { AI_REQUESTED_WITH } from "@/domain/ai/draft";
import { MSI_CUSTOMER_CODE, MSI_PAGE_1, MSI_PAGE_2 } from "@/domain/msl/fixtures";
import { parseTdpGrid } from "@/domain/msl/import";
import { cleanReview, mergeReviews } from "@/domain/msl/review";
import { sampleTdpGrid } from "@/domain/msl/sample";
import type { Ctx } from "@/server/ctx";
import { Forbidden, type Role } from "@/server/auth/roles";
import { AI_NOTICE_VERSION } from "@/server/ai/availability";
import { readAiConfig } from "@/server/ai/config";
import { localStore } from "@/server/files/local-store";
import type { FileStore } from "@/server/files/store";
import { activeBatch, getMslSettings, loadCatalogSkus, saveMslSettings, setSkuCategory } from "./catalog";
import { mslOverview, teamMslSummary } from "./dashboard";
import { insertBatch } from "./import";
import { handleMslPhotoPost, readMslPhoto } from "./photo";
import { confirmReview, markSold, reviewFromOutlet, searchOutlets } from "./rep";

let db: Db;
let root: string;
let store: FileStore;
const TODAY = "2026-11-14";
const FAKE = readAiConfig({ AI_PROVIDER: "fake" });

beforeEach(async () => {
  db = await createTestDb();
  await seedDemo(db);
  await db.update(s.users).set({ aiNoticeVersion: AI_NOTICE_VERSION, aiNoticeAt: new Date() }).where(eq(s.users.id, "ahmed"));
  root = await mkdtemp(path.join(tmpdir(), "msl-"));
  store = localStore(root);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ctxOf = (userId: string, role: Role, companyId = "demo-co"): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const admin = () => ctxOf("demo-admin", "admin");
const ahmed = () => ctxOf("ahmed", "rep");
const sami = () => ctxOf("sami", "supervisor");
const otherRep = () => ctxOf("other-rep", "rep", "other-co");

async function otherAdmin(): Promise<Ctx> {
  await db.insert(s.users).values({ id: "other-admin", companyId: "other-co", role: "admin", name: "Other Admin", login: "other-admin" });
  return ctxOf("other-admin", "admin", "other-co");
}

async function loadSample(ctx: Ctx, grid = sampleTdpGrid(), fileName = "sample.xlsx") {
  const p = parseTdpGrid(grid);
  if (!p.ok) throw new Error("sample does not parse");
  return insertBatch(ctx, { fileName, meta: p.meta, rows: p.rows });
}

const photoReview = () => mergeReviews([cleanReview(MSI_PAGE_1)!, cleanReview(MSI_PAGE_2)!]);

describe("demo MSL seed", () => {
  it("loads about 60 SKUs and 6 outlets through the real import, once", async () => {
    const p = parseTdpGrid(demoMslGrid());
    expect(p.ok && p.errors).toEqual([]);
    const id = await seedDemoMsl(db, "demo-co");
    expect(id).toBeTruthy();
    expect(await seedDemoMsl(db, "demo-co")).toBeNull();
    const batch = await activeBatch(admin());
    expect(batch?.fileName).toBe(DEMO_MSL_FILE);
    const skus = await loadCatalogSkus(admin());
    expect(skus.length).toBeGreaterThanOrEqual(50);
    expect(skus.length).toBeLessThanOrEqual(65);
    const outlets = await db.selectDistinct({ o: s.mslOutletSkus.outletId }).from(s.mslOutletSkus).where(eq(s.mslOutletSkus.batchId, id!));
    expect(outlets).toHaveLength(6);
  });

  it("gives the photo's customer exactly the photo's six missing items", async () => {
    await seedDemoMsl(db, "demo-co");
    const r = await reviewFromOutlet(ahmed(), MSI_CUSTOMER_CODE);
    expect(r?.items.map((i) => i.code).sort()).toEqual(["109010", "109012", "301030", "305300", "402089", "830006"]);
  });
});

describe("import and isolation", () => {
  it("only an admin writes a file, and a new file replaces the active one", async () => {
    await expect(loadSample(ahmed())).rejects.toBeInstanceOf(Forbidden);
    await expect(loadSample(sami())).rejects.toBeInstanceOf(Forbidden);
    const first = await loadSample(admin());
    const second = await loadSample(admin(), sampleTdpGrid(), "second.xlsx");
    const rows = await db.select({ id: s.mslBatches.id, active: s.mslBatches.active }).from(s.mslBatches).where(eq(s.mslBatches.companyId, "demo-co"));
    expect(rows.find((r) => r.id === first)?.active).toBe(false);
    expect(rows.find((r) => r.id === second)?.active).toBe(true);
    expect((await activeBatch(ahmed()))?.id).toBe(second);
  });

  it("another company sees none of this company's file, settings or visits", async () => {
    await seedDemoMsl(db, "demo-co");
    await saveMslSettings(admin(), { requiredBp: 9000, csdBp: null, waterBp: null, lrbBp: null });
    await confirmReview(ahmed(), { review: photoReview(), source: "photo" }, { today: TODAY });
    const oa = await otherAdmin();
    expect(await activeBatch(oa)).toBeNull();
    expect(await loadCatalogSkus(otherRep())).toEqual([]);
    expect(await searchOutlets(otherRep(), "Sample")).toEqual([]);
    expect(await reviewFromOutlet(otherRep(), MSI_CUSTOMER_CODE)).toBeNull();
    expect((await getMslSettings(oa)).requiredBp).toBe(9500);
    const o = await mslOverview(oa, { today: TODAY });
    expect(o.batch).toBeNull();
    expect(o.today.visits).toBe(0);
    expect(o.reps).toEqual([]);
  });

  it("settings and category map are admin only and validated", async () => {
    await expect(saveMslSettings(ahmed(), { requiredBp: 9000, csdBp: null, waterBp: null, lrbBp: null })).rejects.toBeInstanceOf(Forbidden);
    await expect(setSkuCategory(sami(), "999001", "csd")).rejects.toBeInstanceOf(Forbidden);
    expect(await saveMslSettings(admin(), { requiredBp: 10_001, csdBp: null, waterBp: null, lrbBp: null })).toEqual({ ok: false, error: "invalid" });
    expect(await saveMslSettings(admin(), { requiredBp: 9000, csdBp: 9800, waterBp: null, lrbBp: null })).toEqual({ ok: true });
    expect((await getMslSettings(ahmed())).csdBp).toBe(9800);
    await loadSample(admin());
    expect(await setSkuCategory(admin(), "999001", "lrb")).toEqual({ ok: true });
    expect((await loadCatalogSkus(admin())).find((k) => k.code === "999001")?.category).toBe("lrb");
  });
});

describe("rep confirm and sold", () => {
  it("analyses the photo: CSD needs 1, LRB needs 1, Water reached, total needs 1", async () => {
    await seedDemoMsl(db, "demo-co");
    const r = await confirmReview(ahmed(), { review: photoReview(), source: "photo" }, { today: TODAY });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const need = Object.fromEntries(r.analysis.categories.map((c) => [c.category, c.needed]));
    expect(need).toEqual({ csd: 1, water: 0, lrb: 1 });
    expect(r.analysis.total?.needed).toBe(1);
    expect(r.analysis.picks.filter((p) => p.reason === "needed").map((p) => p.code)).toEqual(["830006", "109012"]);
    const [v] = await db.select().from(s.mslVisits).where(eq(s.mslVisits.id, r.visitId));
    expect(v).toMatchObject({ userId: "ahmed", companyId: "demo-co", customerCode: MSI_CUSTOMER_CODE, targetTotal: 117, actualTotal: 111, needed: 1, source: "photo", visitDate: TODAY });
  });

  it("counts only MSL codes, capped at what was missing, and only on the rep's own visit of today", async () => {
    await seedDemoMsl(db, "demo-co");
    const r = await confirmReview(ahmed(), { review: photoReview(), source: "photo" }, { today: TODAY });
    if (!r.ok) throw new Error("confirm failed");
    expect(await markSold(ahmed(), { visitId: r.visitId, codes: ["830006", "109012", "000000"] }, { today: TODAY })).toEqual({ ok: true, soldMsl: 2 });
    const many = ["109010", "109012", "402089", "301030", "830006", "305300", "101701", "101702"];
    expect(await markSold(ahmed(), { visitId: r.visitId, codes: many }, { today: TODAY })).toEqual({ ok: true, soldMsl: 6 });
    expect(await markSold(ahmed(), { visitId: r.visitId, codes: ["830006"] }, { today: "2026-11-15" })).toEqual({ ok: false, error: "not_found" });
    expect(await markSold(otherRep(), { visitId: r.visitId, codes: ["830006"] }, { today: TODAY })).toEqual({ ok: false, error: "not_found" });
    await db.insert(s.users).values({ id: "rep-2", companyId: "demo-co", role: "rep", name: "Rep 2", login: "rep-2", supervisorId: "sami" });
    expect(await markSold(ctxOf("rep-2", "rep"), { visitId: r.visitId, codes: ["830006"] }, { today: TODAY })).toEqual({ ok: false, error: "not_found" });
    expect(await markSold(ahmed(), { visitId: "nope", codes: [] }, { today: TODAY })).toEqual({ ok: false, error: "not_found" });
    expect(await markSold(ahmed(), { visitId: r.visitId, codes: "830006" }, { today: TODAY })).toEqual({ ok: false, error: "invalid" });
  });

  it("refuses an empty review and an admin", async () => {
    await expect(confirmReview(admin(), { review: photoReview(), source: "photo" })).rejects.toBeInstanceOf(Forbidden);
    expect(await confirmReview(ahmed(), { review: { categories: [], items: [] }, source: "manual" })).toEqual({ ok: false, error: "empty" });
    expect(await confirmReview(ahmed(), { review: "x", source: "manual" })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("supervisor and admin views", () => {
  it("the supervisor sees only his own reps", async () => {
    await seedDemoMsl(db, "demo-co");
    const r = await confirmReview(ahmed(), { review: photoReview(), source: "photo" }, { today: TODAY });
    if (!r.ok) throw new Error("confirm failed");
    await markSold(ahmed(), { visitId: r.visitId, codes: ["830006", "109012"] }, { today: TODAY });
    await db.insert(s.users).values({ id: "sup-2", companyId: "demo-co", role: "supervisor", name: "Sup 2", login: "sup-2" });
    await db.insert(s.users).values({ id: "rep-3", companyId: "demo-co", role: "rep", name: "Rep 3", login: "rep-3", supervisorId: "sup-2" });
    await db.update(s.users).set({ aiNoticeVersion: AI_NOTICE_VERSION }).where(eq(s.users.id, "rep-3"));
    await confirmReview(ctxOf("rep-3", "rep"), { review: photoReview(), source: "manual" }, { today: TODAY });

    const mine = await teamMslSummary(sami(), { today: TODAY });
    expect(mine.reps.map((x) => x.userId)).toEqual(["ahmed"]);
    expect(mine.reps[0]).toMatchObject({ visits: 1, soldToday: 2 });
    expect(mine.today).toMatchObject({ visits: 1, soldMsl: 2 });
    const theirs = await teamMslSummary(ctxOf("sup-2", "supervisor"), { today: TODAY });
    expect(theirs.reps.map((x) => x.userId)).toEqual(["rep-3"]);
    await expect(teamMslSummary(ahmed(), { today: TODAY })).rejects.toBeInstanceOf(Forbidden);

    const o = await mslOverview(admin(), { today: TODAY });
    expect(o.today.visits).toBe(2);
    expect(o.overall?.target).toBeGreaterThan(0);
    expect(o.outlets).toHaveLength(6);
    await expect(mslOverview(sami(), { today: TODAY })).rejects.toBeInstanceOf(Forbidden);
  });
});

async function grey(width: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width, height: 900, channels: 3, background: { r: 120, g: 120, b: 120 } } }).jpeg().toBuffer());
}

describe("MSI photo", () => {
  it("reads both pages with the fake provider and keeps no photo", async () => {
    const live = async () => (await db.select({ id: s.files.id }).from(s.files).where(and(eq(s.files.companyId, "demo-co"), isNull(s.files.deletedAt)))).length;
    const before = await live();
    const one = await readMslPhoto(ahmed(), { bytes: await grey(647) }, { config: FAKE, store, today: TODAY });
    const two = await readMslPhoto(ahmed(), { bytes: await grey(648) }, { config: FAKE, store, today: TODAY });
    expect(one.ok && two.ok).toBe(true);
    if (!one.ok || !two.ok) return;
    expect(one.review.customerCode).toBe(MSI_CUSTOMER_CODE);
    expect(one.review.items).toHaveLength(4);
    expect(mergeReviews([one.review, two.review]).items).toHaveLength(6);
    expect(await live()).toBe(before);
    const usage = await db.select().from(s.aiUsage).where(eq(s.aiUsage.feature, "msl_photo"));
    expect(usage.length).toBeGreaterThanOrEqual(2);
  });

  it("says when the photo is not an MSI screen", async () => {
    const r = await readMslPhoto(ahmed(), { bytes: await grey(649) }, { config: FAKE, store, today: TODAY });
    expect(r).toEqual({ ok: false, reason: "not_msi" });
  });

  it("refuses an admin, a missing session and a missing header", async () => {
    await expect(readMslPhoto(admin(), { bytes: await grey(647) }, { config: FAKE, store })).rejects.toBeInstanceOf(Forbidden);
    const form = new FormData();
    form.set("file", new File([Buffer.from(await grey(647))],"p.jpg", { type: "image/jpeg" }));
    const req = (headers: Record<string, string>) => new Request("http://localhost/app/ai/msl-photo", { method: "POST", body: form, headers: { origin: "http://localhost", ...headers } });
    expect((await handleMslPhotoPost(req({ "x-requested-with": AI_REQUESTED_WITH }), null)).status).toBe(401);
    expect((await handleMslPhotoPost(req({ "x-requested-with": AI_REQUESTED_WITH }), admin())).status).toBe(403);
    expect((await handleMslPhotoPost(req({}), ahmed(), { config: FAKE, store })).status).toBe(403);
  });
});
