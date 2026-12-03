// The owner's one button "Create demo company (Pepsi-style)": a separate sample company with the
// HHC printout's lines and patterns, an admin, a supervisor and four reps, December 2026 targets, a
// published EXAMPLE scheme and sample closes. Everything goes through the same domain functions an
// admin and a rep use (createUser, saveLine, saveFieldMap, applyTargets, saveDraft/publishScheme,
// saveClose), each in a context of the demo company only, so the figures are as consistent as real
// ones and no other company is read or written. Idempotent: the company has a fixed id; a second
// press only adds the sample days still missing and never shows the invite links again.
import { and, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { seedDemoMsl } from "@/db/demo-msl";
import type { ISODate } from "@/domain/calendar";
import {
  DEMO_ADMIN,
  DEMO_COMPANY_ID,
  DEMO_COMPANY_NAME,
  DEMO_FIRST_CLOSE,
  DEMO_LAST_CLOSE,
  DEMO_LINES,
  DEMO_PERIOD,
  DEMO_REPS,
  DEMO_SUPERVISOR,
  DEMO_TIME_ZONE,
  demoAliases,
  demoComponents,
  demoDay,
  demoMoney,
  demoTarget,
} from "@/domain/demo/pepsi";
import { setCompanyAi } from "@/server/ai/consent";
import { saveFieldMap } from "@/server/ai/field-map";
import { invitePath } from "@/server/auth/invites";
import { assertRole, type Role } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { getClose, saveClose } from "@/server/repos/closes";
import { loadCalendar } from "@/server/repos/month-data";
import { currentDay } from "@/server/today";
import { DEFAULT_SELLING_WEEKDAYS, WEEK_STARTS_ON } from "./companies";
import { saveLine } from "./lines";
import { publishScheme, saveDraft } from "./schemes";
import { applyTargets } from "./targets";
import { createUser } from "./users";

export type DemoLink = { role: Role; name: string; login: string; path: string };
export type DemoResult =
  | {
      ok: true;
      /** True on the press that created the company: `links` are shown this once. */
      created: boolean;
      companyId: string;
      links: DemoLink[];
      closes: { added: number; done: number; total: number };
    }
  | { ok: false; error: "login_taken" | "setup_failed"; detail?: string };

export type DemoOpts = { today?: ISODate; now?: Date; /** `Date.now()` time after which no more sample days are added (the button can be pressed again). */ deadlineAt?: number };

/** A context of the demo company acting as one of its users; never any other company. */
function demoCtx(base: Ctx, userId: string, role: Role): Ctx {
  return { db: base.db, companyId: DEMO_COMPANY_ID, userId, role, locale: "ar", timeZone: DEMO_TIME_ZONE };
}

async function demoUsers(ctx: Ctx) {
  return ctx.db
    .select({ id: s.users.id, login: s.users.login, role: s.users.role, name: s.users.name })
    .from(s.users)
    .where(eq(s.users.companyId, DEMO_COMPANY_ID));
}

const fail = (error: "login_taken" | "setup_failed", detail?: string): DemoResult => ({ ok: false, error, ...(detail ? { detail } : {}) });

/**
 * Creates the demo company, or completes its sample days. Owner only. The structure (company,
 * users, lines, patterns, targets, scheme) is written in one transaction, so a failure leaves
 * nothing behind and the button can simply be pressed again; the sample closes follow, one
 * `saveClose` each, until `deadlineAt`.
 */
export async function createDemoCompany(owner: Ctx, opts: DemoOpts = {}): Promise<DemoResult> {
  assertRole(owner, ["owner"]);
  const now = opts.now ?? new Date();
  const today = opts.today ?? currentDay(DEMO_TIME_ZONE);

  const [existing] = await owner.db.select({ id: s.companies.id }).from(s.companies).where(eq(s.companies.id, DEMO_COMPANY_ID));
  let links: DemoLink[] = [];
  if (!existing) {
    // Logins are unique across companies: refuse up front rather than touch another company's user.
    const wanted = [DEMO_ADMIN.login, DEMO_SUPERVISOR.login, ...DEMO_REPS.map((r) => r.login)];
    for (const login of wanted) {
      const [u] = await owner.db.select({ id: s.users.id }).from(s.users).where(eq(s.users.login, login));
      if (u) return fail("login_taken", login);
    }
    try {
      links = await owner.db.transaction(async (tx) => createStructure({ ...owner, db: tx as unknown as Ctx["db"] }, today));
    } catch (e) {
      console.error("demo company setup failed", e instanceof Error ? e.name : "unknown error");
      return fail("setup_failed", e instanceof DemoSetupError ? e.message : undefined);
    }
  }

  const closes = await addSampleCloses(owner, today, now, opts.deadlineAt ?? Number.POSITIVE_INFINITY);
  try {
    await seedDemoMsl(owner.db, DEMO_COMPANY_ID); // idempotent: the sample TDP file for the must-sell-list screens
  } catch (e) {
    console.error("demo MSL data failed", e instanceof Error ? e.name : "unknown error");
  }
  return { ok: true, created: !existing, companyId: DEMO_COMPANY_ID, links, closes };
}

/** A step of the setup was refused by its domain function (the message names the step only). */
class DemoSetupError extends Error {}
function must<T extends { ok: boolean }>(step: string, r: T): T {
  if (!r.ok) throw new DemoSetupError(step);
  return r;
}

async function createStructure(owner: Ctx, today: ISODate): Promise<DemoLink[]> {
  const db = owner.db;
  await db.insert(s.companies).values({
    id: DEMO_COMPANY_ID,
    name: DEMO_COMPANY_NAME,
    currency: "SAR",
    timeZone: DEMO_TIME_ZONE,
    defaultLocale: "ar",
    sellingWeekdays: DEFAULT_SELLING_WEEKDAYS,
    weekStartsOn: WEEK_STARTS_ON,
  });
  // The admin is created by the same function an admin uses for a colleague, in a bootstrap context
  // of the demo company (createUser reads only the company and the role from it).
  const boot = demoCtx(owner, "demo-bootstrap", "admin");
  const admin = must("admin", await createUser(boot, { name: DEMO_ADMIN.name, login: DEMO_ADMIN.login, role: "admin", locale: "ar" }));
  if (!admin.ok) throw new DemoSetupError("admin");
  const adminCtx = demoCtx(owner, admin.userId, "admin");
  const links: DemoLink[] = [{ role: "admin", name: DEMO_ADMIN.name, login: DEMO_ADMIN.login, path: invitePath("admin", admin.inviteToken) }];

  const sup = must("supervisor", await createUser(adminCtx, { name: DEMO_SUPERVISOR.name, login: DEMO_SUPERVISOR.login, role: "supervisor" }));
  if (!sup.ok) throw new DemoSetupError("supervisor");
  links.push({ role: "supervisor", name: DEMO_SUPERVISOR.name, login: DEMO_SUPERVISOR.login, path: invitePath("supervisor", sup.inviteToken) });
  const repIds: string[] = [];
  for (const r of DEMO_REPS) {
    const rep = must(`rep ${r.login}`, await createUser(adminCtx, { name: r.name, login: r.login, role: "rep", supervisorId: sup.userId }));
    if (!rep.ok) throw new DemoSetupError("rep");
    repIds.push(rep.userId);
    links.push({ role: "rep", name: r.name, login: r.login, path: invitePath("rep", rep.inviteToken) });
  }

  const lineIds = new Map<string, string>();
  for (const [i, l] of DEMO_LINES.entries()) {
    const saved = must(`line ${l.code}`, await saveLine(adminCtx, { code: l.code, nameAr: l.nameAr, nameEn: l.nameEn, nameUr: l.nameUr, unit: "cases", kind: "sales", sort: i + 1, groupCode: l.groupCode, sizeMl: l.sizeMl, packsPerCase: null }, { today }));
    if (!saved.ok) throw new DemoSetupError("line");
    lineIds.set(l.code, saved.id);
  }

  must("patterns", await saveFieldMap(adminCtx, { version: 0, aliases: demoAliases() }));
  await setCompanyAi(adminCtx, true);

  must(
    "targets",
    await applyTargets(
      adminCtx,
      {
        ...DEMO_PERIOD,
        source: "form",
        entries: repIds.flatMap((userId, ri) => DEMO_LINES.map((l) => ({ userId, lineId: lineIds.get(l.code)!, amount: demoTarget(DEMO_REPS[ri]!, l) }))),
      },
      db,
    ),
  );

  const draft = must("scheme draft", await saveDraft(adminCtx, { ...DEMO_PERIOD, components: demoComponents((code) => lineIds.get(code)!), expectedVersion: 0, expectedDraftRev: 0 }));
  if (!("draftRev" in draft)) throw new DemoSetupError("scheme draft");
  must("scheme publish", await publishScheme(adminCtx, { ...DEMO_PERIOD, expectedVersion: 0, expectedDraftRev: draft.draftRev }));
  return links;
}

/** The selling days sample closes cover: from `DEMO_FIRST_CLOSE` to `DEMO_LAST_CLOSE`, never after today. */
async function sampleDates(ctx: Ctx, today: ISODate): Promise<ISODate[]> {
  const last = today < DEMO_LAST_CLOSE ? today : DEMO_LAST_CLOSE;
  const months = new Set([DEMO_FIRST_CLOSE.slice(0, 7), last.slice(0, 7)]);
  const out: ISODate[] = [];
  for (const ym of [...months].sort()) {
    const [y, m] = ym.split("-").map(Number) as [number, number];
    const cal = await loadCalendar(ctx, y, m);
    for (const d of cal.selling) if (d >= DEMO_FIRST_CLOSE && d <= last) out.push(d);
  }
  return out.sort();
}

async function addSampleCloses(owner: Ctx, today: ISODate, now: Date, deadlineAt: number): Promise<{ added: number; done: number; total: number }> {
  const users = await demoUsers(owner);
  const reps = DEMO_REPS.map((r) => users.find((u) => u.login === r.login && u.role === "rep"));
  if (reps.some((r) => !r)) return { added: 0, done: 0, total: 0 };
  const lines = await owner.db
    .select({ id: s.targetLines.id, code: s.targetLines.code })
    .from(s.targetLines)
    .where(and(eq(s.targetLines.companyId, DEMO_COMPANY_ID), eq(s.targetLines.active, true)));
  const idOf = new Map(lines.map((l) => [l.code, l.id]));
  const dates = await sampleDates(demoCtx(owner, reps[0]!.id, "rep"), today);
  let added = 0;
  let done = 0;
  for (const [di, date] of dates.entries()) {
    for (const [ri, rep] of reps.entries()) {
      const ctx = demoCtx(owner, rep!.id, "rep");
      if (await getClose(ctx, date)) {
        done += 1;
        continue;
      }
      if (Date.now() > deadlineAt) continue;
      const day = demoDay(ri, di);
      const cases = Object.values(day).reduce((a, b) => a + b, 0);
      const money = demoMoney(ri, di, cases);
      const collections = money.cash + money.pos + money.transfer;
      const r = await saveClose(
        ctx,
        {
          date,
          lines: Object.fromEntries(Object.entries(day).flatMap(([code, n]) => (idOf.has(code) ? [[idOf.get(code)!, n]] : []))),
          focus: {},
          // A van sale is collected on the spot here: the day's sales are the day's collections.
          cashSales: 0,
          creditSales: 0,
          collections,
          collectedCash: money.cash,
          collectedPos: money.pos,
          collectedTransfer: money.transfer,
          expenses: 0,
          loaded: 0,
          sold: 0,
          returned: 0,
          returns: [],
          note: "",
          moneyEntered: true,
        },
        { today, now },
      );
      if (r.ok) {
        added += 1;
        done += 1;
      }
    }
  }
  return { added, done, total: dates.length * reps.length };
}

/** Whether the demo company exists (for the button's label). Owner only. */
export async function demoCompanyExists(owner: Ctx): Promise<boolean> {
  assertRole(owner, ["owner"]);
  const [c] = await owner.db.select({ id: s.companies.id }).from(s.companies).where(eq(s.companies.id, DEMO_COMPANY_ID));
  return Boolean(c);
}
