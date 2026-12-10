import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import ExcelJS from "exceljs";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { hashToken } from "@/server/auth/token";
import { peekInvite } from "@/server/auth/invites";
import { Forbidden } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { buildRepImportTemplate, runRepImport } from "./rep-import";
import { handleRepImport } from "./rep-import-request";

// Plan 4 D4: reps and supervisors created in bulk, all or nothing, through createUser.

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let db: Db;
let seed: SeedResult;
beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const ctxOf = (userId: string, role: Ctx["role"], companyId = seed.companyId): Ctx => ({ db, companyId, userId, role, locale: "ar", timeZone: "Asia/Riyadh" });
const admin = () => ctxOf(seed.adminId, "admin");

async function xlsx(rows: unknown[][], header = ["name", "login", "role", "supervisor", "language"]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("reps");
  ws.addRow(header);
  for (const r of rows) ws.addRow(r);
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
const userCount = async () => (await db.select({ id: s.users.id }).from(s.users)).length;

describe("runRepImport", () => {
  it("preview writes nothing and lists the accounts", async () => {
    const before = await userCount();
    const r = await runRepImport(admin(), await xlsx([["مندوب جديد", "0551112233", "rep", "sami", ""]]), "preview");
    expect(r).toEqual({ ok: true, mode: "preview", rows: [{ name: "مندوب جديد", login: "0551112233", role: "rep", supervisorLogin: "sami", locale: null }] });
    expect(await userCount()).toBe(before);
  });

  it("apply creates supervisors first, links reps to them, and returns each invite once (only its hash is stored)", async () => {
    const r = await runRepImport(
      admin(),
      await xlsx([
        ["علي", "ali.k", "rep", "newsup", "ur"],
        ["مشرف جديد", "newsup", "supervisor", "", "en"],
        ["حسن", "0559998877", "rep", "sami", ""],
      ]),
      "apply",
    );
    if (!r.ok || r.mode !== "apply") throw new Error(JSON.stringify(r));
    expect(r.created.map((c) => [c.login, c.role])).toEqual([["newsup", "supervisor"], ["ali.k", "rep"], ["0559998877", "rep"]]);
    const users = await db.select().from(s.users).where(inArray(s.users.login, ["ali.k", "newsup", "0559998877"]));
    const by = Object.fromEntries(users.map((u) => [u.login, u]));
    expect(by["ali.k"]).toMatchObject({ companyId: seed.companyId, role: "rep", supervisorId: by["newsup"]!.id, locale: "ur" });
    expect(by["newsup"]).toMatchObject({ role: "supervisor", supervisorId: null, locale: "en" });
    expect(by["0559998877"]).toMatchObject({ supervisorId: seed.supervisorId, locale: "ar" });
    for (const c of r.created) {
      expect(await peekInvite(db, c.inviteToken)).toMatchObject({ login: c.login });
      const stored = await db.select({ tokenHash: s.invites.tokenHash }).from(s.invites).where(eq(s.invites.tokenHash, hashToken(c.inviteToken)));
      expect(stored).toHaveLength(1);
      const clear = await db.select({ id: s.invites.id }).from(s.invites).where(eq(s.invites.tokenHash, c.inviteToken));
      expect(clear).toHaveLength(0);
    }
  });

  it("all or nothing: one bad row and no account is created", async () => {
    const before = await userCount();
    const r = await runRepImport(admin(), await xlsx([["A", "good1", "rep"], ["B", "x", "rep"]]), "apply");
    expect(r).toEqual({ ok: false, errors: [{ row: 3, column: "login", code: "invalid_login" }] });
    expect(await userCount()).toBe(before);
  });

  it("a login used by another company's account is refused; another company's supervisor is unknown", async () => {
    const [other] = await db.select({ login: s.users.login }).from(s.users).where(eq(s.users.id, seed.otherRepId));
    await db.insert(s.users).values({ id: "osup", companyId: "other-co", role: "supervisor", name: "OS", login: "othersup" });
    const r = await runRepImport(admin(), await xlsx([["A", other!.login, "rep"], ["B", "bbb", "rep", "othersup"]]), "apply");
    expect(r).toEqual({ ok: false, errors: [{ row: 2, column: "login", code: "taken" }, { row: 3, column: "supervisor", code: "unknown_supervisor" }] });
  });

  it("a login created between the check and the apply is caught inside the transaction", async () => {
    const file = await xlsx([["A", "racer", "rep"], ["B", "racer2", "rep"]]);
    expect((await runRepImport(admin(), file, "preview")).ok).toBe(true);
    await db.insert(s.users).values({ id: "r2", companyId: "other-co", role: "rep", name: "R", login: "racer2" });
    const before = await userCount();
    expect(await runRepImport(admin(), file, "apply")).toEqual({ ok: false, errors: [{ row: 3, column: "login", code: "taken" }] });
    expect(await userCount()).toBe(before);
  });

  it("only an admin may run it or download the template", async () => {
    const file = await xlsx([["A", "aaa", "rep"]]);
    for (const c of [ctxOf(seed.repId, "rep"), ctxOf(seed.supervisorId, "supervisor"), ctxOf(seed.ownerId, "owner", "platform")]) {
      await expect(runRepImport(c, file, "apply")).rejects.toBeInstanceOf(Forbidden);
      await expect(buildRepImportTemplate(c)).rejects.toBeInstanceOf(Forbidden);
    }
  });

  it("not an Excel file: a read error, nothing written", async () => {
    expect(await runRepImport(admin(), new TextEncoder().encode("hello").buffer as ArrayBuffer, "apply")).toEqual({ ok: false, readError: "not_xlsx" });
  });

  it("the template lists only the company's own active supervisors", async () => {
    await db.insert(s.users).values({ id: "osup", companyId: "other-co", role: "supervisor", name: "OS", login: "othersup" });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildRepImportTemplate(admin())) as unknown as ArrayBuffer);
    expect(wb.worksheets[0]!.getRow(1).values).toEqual([undefined, "name", "login", "role", "supervisor", "language"]);
    const sups = wb.getWorksheet("المشرفون")!;
    const logins: unknown[] = [];
    sups.eachRow((row, i) => i > 1 && logins.push(row.getCell(1).value));
    expect(logins).toEqual(["sami"]);
  });
});

describe("handleRepImport", () => {
  const URL_ = "https://app.test/admin/uploads/reps";
  async function request(fd: FormData, extra: Record<string, string> = {}) {
    const res = new Response(fd);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const headers = new Headers({ host: "app.test", origin: "https://app.test", "x-requested-with": "upload", "content-type": res.headers.get("content-type")!, "content-length": String(bytes.byteLength), ...extra });
    return new Request(URL_, { method: "POST", headers, body: bytes });
  }
  const form = async (mode: string) => {
    const fd = new FormData();
    fd.set("mode", mode);
    fd.set("file", new File([await xlsx([["A", "viahttp", "rep"]])], "reps.xlsx"));
    return fd;
  };

  it("refuses anyone but an admin, and a request without the custom header or from another origin", async () => {
    expect((await handleRepImport(await request(await form("apply")), null)).status).toBe(403);
    expect((await handleRepImport(await request(await form("apply")), ctxOf(seed.repId, "rep"))).status).toBe(403);
    expect((await handleRepImport(await request(await form("apply"), { "x-requested-with": "" }), admin())).status).toBe(403);
    expect((await handleRepImport(await request(await form("apply"), { origin: "https://evil.test" }), admin())).status).toBe(403);
    expect(await db.select().from(s.users).where(eq(s.users.login, "viahttp"))).toEqual([]);
  });

  it("an admin's apply creates the account and the reply is not cached", async () => {
    const res = await handleRepImport(await request(await form("apply")), admin());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { outcome: { ok: boolean; created: { login: string }[] } };
    expect(body.outcome.created.map((c) => c.login)).toEqual(["viahttp"]);
  });
});
