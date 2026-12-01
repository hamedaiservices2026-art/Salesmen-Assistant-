import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import { createSession } from "@/server/auth/sessions";
import { GET } from "./route";

const h = vi.hoisted(() => {
  class Redirect extends Error {
    constructor(public url: string) {
      super(`redirect ${url}`);
    }
  }
  return { Redirect, db: undefined as unknown, jar: new Map<string, string>() };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new h.Redirect(url);
  },
}));
vi.mock("@/db/client", () => ({ getDb: async () => h.db }));

let db: Db;
let seed: SeedResult;

beforeEach(async () => {
  db = await createTestDb();
  h.db = db;
  h.jar.clear();
  seed = await seedDemo(db);
  vi.stubEnv("APP_TODAY", "2026-12-01");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const call = (query: string) => GET(new Request(`http://x/admin/statement/export?${query}`));

describe("GET /admin/statement/export", () => {
  it("an admin gets the rep's statement as an attachment named by the month only", async () => {
    h.jar.set("session", await createSession(db, seed.adminId));
    const res = await call(`rep=${seed.repId}&ym=2026-11`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="statement-2026-11.xlsx"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["الملخص", "الأيام"]);
  });

  it("another company's rep, a non-seller, a bad or future month: 404 with no body leak", async () => {
    h.jar.set("session", await createSession(db, seed.adminId));
    for (const q of [`rep=${seed.otherRepId}&ym=2026-11`, `rep=${seed.adminId}&ym=2026-11`, `rep=${seed.repId}&ym=2026-13`, `rep=${seed.repId}&ym=2027-01`, `ym=2026-11`, `rep=${seed.repId}`]) {
      const res = await call(q);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("Not found");
    }
  });

  it("no session, a rep, a supervisor and the owner get no file: a redirect", async () => {
    const redirectOf = async () => {
      try {
        const res = await call(`rep=${seed.repId}&ym=2026-11`);
        return { leaked: await res.text() };
      } catch (e) {
        return e instanceof h.Redirect ? e.url : e;
      }
    };
    expect(await redirectOf()).toMatch(/^\/admin\/signin/);
    h.jar.set("session", await createSession(db, seed.repId));
    expect(await redirectOf()).toMatch(/^\/app/);
    h.jar.set("session", await createSession(db, seed.supervisorId));
    expect(await redirectOf()).toMatch(/^\/app/);
    h.jar.set("session", await createSession(db, seed.ownerId));
    expect(await redirectOf()).toMatch(/^\/admin/);
  });
});
