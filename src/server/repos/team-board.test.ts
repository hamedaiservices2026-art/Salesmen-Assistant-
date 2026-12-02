import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { Forbidden, type Role } from "@/server/auth/roles";
import { saveClose, type CloseForm } from "./closes";
import { getMonthView } from "./month-view";
import { getTeamBoard } from "./team-board";

let db: Db;
let seed: SeedResult;
const TODAY = "2026-11-14";

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const as = (userId: string, role: Role, companyId = seed.companyId): Ctx => ({ db, companyId, userId, role, locale: "en", timeZone: "Asia/Riyadh" });
const sami = () => as(seed.supervisorId, "supervisor");

const close = (date: string, bev: number): CloseForm => ({
  date,
  lines: { bev, food: 700_000, coll: 0 },
  focus: {},
  cashSales: 0,
  creditSales: 0,
  collections: 0,
  expenses: 0,
  loaded: 0,
  sold: 0,
  returned: 0,
  returns: [],
  note: "",
  moneyEntered: false,
});

describe("the supervisor's today board", () => {
  it("lists only his active reps, who has not closed first, with the same figures the rep sees", async () => {
    expect(await saveClose(as("khaled", "rep"), close(TODAY, 130), { today: TODAY })).toEqual({ ok: true });
    const board = await getTeamBoard(sami(), { today: TODAY });
    expect(board.reps.map((r) => r.repId)).toEqual(["ahmed", "khaled"]);
    expect(board.summary).toEqual({ total: 2, closed: 1, notClosed: 1 });
    expect(board.todaySelling).toBe(true);

    const [ahmed, khaled] = board.reps;
    expect(ahmed).toMatchObject({ name: "أحمد", closedToday: false, lastClose: "2026-11-12", daysWithoutMoney: 0 });
    const view = await getMonthView(as("ahmed", "rep"), { year: 2026, month: 11, today: TODAY });
    const bev = ahmed!.entries.find((e) => e.key === "bev")!;
    const viewBev = view.lines.find((l) => l.lineId === "bev")!;
    expect(bev).toMatchObject({ achieved: viewBev.achieved, target: viewBev.target, expected: viewBev.pace.expected, status: viewBev.pace.status, today: null, needToday: 124 });
    expect(ahmed!.entries.map((e) => e.key)).toEqual(["bev", "food", "coll"]);

    expect(khaled).toMatchObject({ closedToday: true, lastClose: TODAY, daysWithoutMoney: 1 });
    expect(khaled!.entries.find((e) => e.key === "bev")).toMatchObject({ today: 130 });
    expect(khaled!.entries.find((e) => e.key === "food")).toMatchObject({ today: 700_000 });
  });

  it("an inactive rep or one moved to another supervisor drops off", async () => {
    await db.update(s.users).set({ active: false }).where(eq(s.users.id, "khaled"));
    await db.update(s.users).set({ supervisorId: null }).where(eq(s.users.id, "ahmed"));
    expect((await getTeamBoard(sami(), { today: TODAY })).reps).toEqual([]);
  });

  it("a day off says so", async () => {
    // 2026-11-13 is a Friday, not a selling day.
    const board = await getTeamBoard(sami(), { today: "2026-11-13" });
    expect(board.todaySelling).toBe(false);
  });

  it("refuses a rep, an admin and the owner", async () => {
    await expect(getTeamBoard(as("ahmed", "rep"), { today: TODAY })).rejects.toBeInstanceOf(Forbidden);
    await expect(getTeamBoard(as(seed.adminId, "admin"), { today: TODAY })).rejects.toBeInstanceOf(Forbidden);
    await expect(getTeamBoard(as(seed.ownerId, "owner", "platform"), { today: TODAY })).rejects.toBeInstanceOf(Forbidden);
  });

  it("another company's supervisor with the same id sees nothing of this company", async () => {
    const board = await getTeamBoard(as(seed.supervisorId, "supervisor", "other-co"), { today: TODAY });
    expect(board.reps).toEqual([]);
  });
});
