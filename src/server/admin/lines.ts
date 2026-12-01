import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, max } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { referencedGroupCodes, referencedLineIds } from "@/domain/commission";
import { pickScheme } from "@/domain/carry";
import { isGroupCode, isLineCode, lineShapeError, missingStandardLines, PACKS_PER_CASE_MAX, SIZE_ML_MAX, type LineKind } from "@/domain/lines";
import type { Unit } from "@/domain/money";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { isUniqueViolation } from "@/server/db-errors";
import type { LineInfo } from "@/server/repos/month-data";
import { currentDay } from "@/server/today";
import type { ISODate } from "@/domain/calendar";

export type LineRow = Omit<LineInfo, "createdOn"> & { sort: number; active: boolean; inUse: boolean };

export type LineInput = {
  /** The line to change; omitted to create one. */
  id?: string;
  code: string;
  nameAr: string;
  nameEn: string;
  nameUr: string;
  unit: Unit;
  kind: LineKind;
  /** Create only: the order. An update changes it only when given (the edit form leaves it out). */
  sort?: number;
  /** Create only: whether the line starts active. An update changes it only when given. */
  active?: boolean;
  /** Optional category code (beverage, food, ...); null or "" for none. Omitted on an update: unchanged. */
  groupCode?: string | null;
  /** Optional package size in ml (1 to 5000); null for none. Omitted on an update: unchanged. */
  sizeMl?: number | null;
  /** Packs per case (1 to 100) for a line also sold in packs (250 ml: 5); null for none. Omitted: none on a create, unchanged on an update. */
  packsPerCase?: number | null;
  /** The group this line is the total of (its figure = the sum of that group's lines); a sales line only. null or "" for none. Omitted on an update: unchanged. */
  sumOfGroup?: string | null;
};

export type SaveLineResult = { ok: true; id: string } | { ok: false; errors: Record<string, string> };
export type LineActionResult = { ok: true } | { ok: false; error: "not_found" | "in_scheme" };
type LineOpts = { today?: ISODate };

/**
 * What the PUBLISHED schemes of the current or a later month, and the earlier one carried into the
 * current month, name (drafts do not count): line ids, and category codes (`group:<code>`).
 * Turning off a line they name, directly or as a member of a named category, would change what the
 * scheme pays a rep, so it is refused (R23b).
 */
async function namedByCurrentSchemes(db: Db, companyId: string, today: ISODate): Promise<{ lineIds: Set<string>; groupCodes: Set<string> }> {
  const rows = await db
    .select({ year: s.schemes.year, month: s.schemes.month, components: s.schemes.components })
    .from(s.schemes)
    .where(and(eq(s.schemes.companyId, companyId), eq(s.schemes.published, true)));
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const thisMonth = year * 100 + month;
  // The scheme in force this month may be an earlier month's, carried forward (`pickScheme`): it counts too.
  const inForce = pickScheme(rows.map((r) => ({ ...r, published: true })), year, month);
  const current = rows.filter((r) => r.year * 100 + r.month >= thisMonth || (inForce !== null && r.year === inForce.year && r.month === inForce.month));
  return {
    lineIds: new Set(current.flatMap((r) => referencedLineIds(r.components))),
    groupCodes: new Set(current.flatMap((r) => referencedGroupCodes(r.components))),
  };
}

/** The category a line counts in for a `group:<code>` reference (`schemeGroups`): a sales line that is not a total. */
function memberOf(l: { kind: LineKind; groupCode: string | null; sumOfGroup: string | null }): string | null {
  return l.kind === "sales" && !l.sumOfGroup && l.groupCode ? l.groupCode : null;
}

/** True when a current published scheme names the line, directly or through its category. */
async function namedByCurrentScheme(db: Db, companyId: string, line: { id: string; kind: LineKind; groupCode: string | null; sumOfGroup: string | null }, today: ISODate): Promise<boolean> {
  const named = await namedByCurrentSchemes(db, companyId, today);
  const group = memberOf(line);
  return named.lineIds.has(line.id) || (group !== null && named.groupCodes.has(group));
}

const NAME_MAX = 80;
const UNITS = ["cases", "value", "outlets"] as const satisfies readonly Unit[];
const KINDS = ["sales", "collection", "coverage"] as const satisfies readonly LineKind[];
const SORT_MAX = 100_000;

/**
 * Everything that refers to a `target_lines.id`: the tables that point at it, and the line ids that
 * scheme components name in their JSON (published components and saved drafts; not a foreign key).
 * A line named here is "in use": its code, unit and kind are fixed, because changing them would
 * change what the stored figures or a scheme mean. To make another table count (coverage updates),
 * add one entry; nothing else needs to change. Saving or publishing a scheme locks the lines it
 * names before validating, and `saveLine` locks the line before this check, so the two take turns.
 */
const LINE_REFERENCES: ReadonlyArray<(db: Db, companyId: string) => Promise<{ lineId: string }[]>> = [
  (db, companyId) =>
    db.selectDistinct({ lineId: s.targets.lineId }).from(s.targets).where(eq(s.targets.companyId, companyId)),
  (db, companyId) =>
    db.selectDistinct({ lineId: s.closeLines.lineId }).from(s.closeLines).where(eq(s.closeLines.companyId, companyId)),
  (db, companyId) =>
    db
      .selectDistinct({ lineId: s.coverageUpdates.lineId })
      .from(s.coverageUpdates)
      .where(eq(s.coverageUpdates.companyId, companyId)),
  async (db, companyId) => {
    const rows = await db
      .select({ components: s.schemes.components, draft: s.schemes.draft })
      .from(s.schemes)
      .where(eq(s.schemes.companyId, companyId));
    const direct = rows.flatMap((r) => [...referencedLineIds(r.components), ...referencedLineIds(r.draft)]);
    // A category a scheme names (`group:<code>`) puts each of its lines in use: changing a member's
    // unit or kind would change what the category adds up.
    const codes = [...new Set(rows.flatMap((r) => [...referencedGroupCodes(r.components), ...referencedGroupCodes(r.draft)]))];
    const members =
      codes.length === 0
        ? []
        : (
            await db
              .select({ id: s.targetLines.id, kind: s.targetLines.kind, groupCode: s.targetLines.groupCode, sumOfGroup: s.targetLines.sumOfGroup })
              .from(s.targetLines)
              .where(and(eq(s.targetLines.companyId, companyId), inArray(s.targetLines.groupCode, codes)))
          )
            .filter((l) => memberOf(l) !== null)
            .map((l) => l.id);
    return [...direct, ...members].map((lineId) => ({ lineId }));
  },
];

/** The ids of the company's lines that something refers to. */
async function linesInUse(db: Db, companyId: string): Promise<Set<string>> {
  const found = await Promise.all(LINE_REFERENCES.map((query) => query(db, companyId)));
  return new Set(found.flat().map((r) => r.lineId));
}

/** All of the company's lines, active or not, in display order. */
export async function listAllLines(ctx: Ctx): Promise<LineRow[]> {
  assertRole(ctx, ["admin"]);
  const [rows, used] = await Promise.all([
    ctx.db
      .select()
      .from(s.targetLines)
      .where(eq(s.targetLines.companyId, ctx.companyId))
      .orderBy(asc(s.targetLines.sort), asc(s.targetLines.id)),
    linesInUse(ctx.db, ctx.companyId),
  ]);
  return rows.map((r) => ({
    lineId: r.id,
    code: r.code,
    nameAr: r.nameAr,
    nameEn: r.nameEn,
    nameUr: r.nameUr,
    unit: r.unit,
    kind: r.kind,
    sort: r.sort,
    active: r.active,
    inUse: used.has(r.id),
    groupCode: r.groupCode,
    sizeMl: r.sizeMl,
    packsPerCase: r.packsPerCase,
    sumOfGroup: r.sumOfGroup,
  }));
}

/**
 * Creates a line or changes one of the caller's company. Field problems come back as
 * `errors[field] = code`; a line id outside the company is `errors.id = "not_found"`.
 * `unit` carries the shape errors of `lineShapeError`. Once a line is in use its code, unit and kind
 * are fixed (`in_use`); names, order and the active flag can always change.
 */
export async function saveLine(ctx: Ctx, input: LineInput, opts: LineOpts = {}): Promise<SaveLineResult> {
  assertRole(ctx, ["admin"]);
  const errors: Record<string, string> = {};
  const code = String(input.code ?? "").trim().toLowerCase();
  if (!isLineCode(code)) errors.code = "invalid";
  const nameAr = String(input.nameAr ?? "").trim();
  const nameEn = String(input.nameEn ?? "").trim();
  const nameUr = String(input.nameUr ?? "").trim();
  if (!nameAr) errors.nameAr = "required";
  for (const [field, value] of [["nameAr", nameAr], ["nameEn", nameEn], ["nameUr", nameUr]] as const) {
    if (value.length > NAME_MAX) errors[field] = "invalid";
  }
  const unitOk = UNITS.includes(input.unit);
  const kindOk = KINDS.includes(input.kind);
  if (!unitOk) errors.unit = "invalid";
  if (!kindOk) errors.kind = "invalid";
  if (unitOk && kindOk) {
    const shape = lineShapeError({ unit: input.unit, kind: input.kind });
    if (shape) errors.unit = shape;
  }
  if (input.sort !== undefined && (!Number.isInteger(input.sort) || input.sort < 0 || input.sort > SORT_MAX)) errors.sort = "invalid";
  if (input.active !== undefined && typeof input.active !== "boolean") errors.active = "invalid";
  const groupCode = input.groupCode === undefined ? undefined : input.groupCode === null ? null : String(input.groupCode).trim().toLowerCase() || null;
  if (groupCode !== undefined && groupCode !== null && !isGroupCode(groupCode)) errors.groupCode = "invalid";
  if (input.sizeMl !== undefined && input.sizeMl !== null && (!Number.isInteger(input.sizeMl) || input.sizeMl < 1 || input.sizeMl > SIZE_ML_MAX)) errors.sizeMl = "invalid";
  if (input.packsPerCase !== undefined && input.packsPerCase !== null && (!Number.isInteger(input.packsPerCase) || input.packsPerCase < 1 || input.packsPerCase > PACKS_PER_CASE_MAX)) errors.packsPerCase = "invalid";
  const sumOfGroup = input.sumOfGroup === undefined ? undefined : input.sumOfGroup === null ? null : String(input.sumOfGroup).trim().toLowerCase() || null;
  if (sumOfGroup !== undefined && sumOfGroup !== null) {
    if (!isGroupCode(sumOfGroup)) errors.sumOfGroup = "invalid";
    else if (input.kind !== "sales") errors.sumOfGroup = "total_needs_sales";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const grouping = {
    ...(sumOfGroup !== undefined ? { sumOfGroup } : {}),
    ...(groupCode !== undefined ? { groupCode } : {}),
    ...(input.sizeMl !== undefined ? { sizeMl: input.sizeMl } : {}),
    ...(input.packsPerCase !== undefined ? { packsPerCase: input.packsPerCase } : {}),
  };

  try {
    return await ctx.db.transaction(async (tx) => {
      const db = tx as unknown as Db;
      const [clash] = await tx
        .select({ id: s.targetLines.id })
        .from(s.targetLines)
        .where(and(eq(s.targetLines.companyId, ctx.companyId), eq(s.targetLines.code, code)));

      if (input.id === undefined) {
        if (clash) return { ok: false as const, errors: { code: "taken" } };
        // A new line may join a category a current scheme names only in the category's unit: in
        // another unit the category would stop adding up (no single unit), changing what it pays.
        const joins = (input.active ?? true) ? memberOf({ kind: input.kind, groupCode: groupCode ?? null, sumOfGroup: sumOfGroup ?? null }) : null;
        if (joins !== null) {
          const named = await namedByCurrentSchemes(db, ctx.companyId, opts.today ?? currentDay(ctx.timeZone));
          if (named.groupCodes.has(joins)) {
            const members = await tx
              .select({ unit: s.targetLines.unit, kind: s.targetLines.kind, groupCode: s.targetLines.groupCode, sumOfGroup: s.targetLines.sumOfGroup })
              .from(s.targetLines)
              .where(and(eq(s.targetLines.companyId, ctx.companyId), eq(s.targetLines.active, true), eq(s.targetLines.groupCode, joins)));
            if (members.some((m) => memberOf(m) !== null && m.unit !== input.unit)) return { ok: false as const, errors: { groupCode: "in_scheme" } };
          }
        }
        // `target_lines.id` is one global key across companies, so the id is qualified by the company;
        // inside a company a line is addressed by its code. A code that was changed away from the one
        // its id carries leaves that id behind, so a later line with the old code gets a unique suffix.
        const qualified = `${ctx.companyId}-${code}`;
        const [idTaken] = await tx.select({ id: s.targetLines.id }).from(s.targetLines).where(eq(s.targetLines.id, qualified));
        const id = idTaken ? `${qualified}-${randomUUID()}` : qualified;
        const [top] = await tx
          .select({ top: max(s.targetLines.sort) })
          .from(s.targetLines)
          .where(eq(s.targetLines.companyId, ctx.companyId));
        await tx.insert(s.targetLines).values({
          id,
          companyId: ctx.companyId,
          code,
          nameAr,
          nameEn,
          nameUr,
          unit: input.unit,
          kind: input.kind,
          sort: input.sort ?? (top?.top ?? 0) + 1,
          active: input.active ?? true,
          ...grouping,
        });
        return { ok: true as const, id };
      }

      // The row lock makes a close that is being saved wait, so "in use" cannot change under this check.
      const [line] = await tx
        .select()
        .from(s.targetLines)
        .where(and(eq(s.targetLines.id, String(input.id)), eq(s.targetLines.companyId, ctx.companyId)))
        .for("update");
      if (!line) return { ok: false as const, errors: { id: "not_found" } };
      if (clash && clash.id !== line.id) return { ok: false as const, errors: { code: "taken" } };

      const shapeChanged = code !== line.code || input.unit !== line.unit || input.kind !== line.kind;
      if (shapeChanged && (await linesInUse(db, ctx.companyId)).has(line.id)) {
        const locked: Record<string, string> = {};
        if (code !== line.code) locked.code = "in_use";
        if (input.unit !== line.unit) locked.unit = "in_use";
        if (input.kind !== line.kind) locked.kind = "in_use";
        return { ok: false as const, errors: locked };
      }
      const today = opts.today ?? currentDay(ctx.timeZone);
      const turnsOff = input.active === false && line.active;
      if (turnsOff && (await namedByCurrentScheme(db, ctx.companyId, line, today))) {
        return { ok: false as const, errors: { active: "in_scheme" } };
      }
      // Moving a line into or out of a category a current scheme names (its group, or making it the
      // category's total) changes what that category adds up, so what the scheme pays: refused.
      const after = { kind: input.kind, groupCode: groupCode === undefined ? line.groupCode : groupCode, sumOfGroup: sumOfGroup === undefined ? line.sumOfGroup : sumOfGroup };
      const wasIn = line.active ? memberOf(line) : null;
      const willBeIn = (input.active ?? line.active) ? memberOf(after) : null;
      if (wasIn !== willBeIn) {
        const named = await namedByCurrentSchemes(db, ctx.companyId, today);
        if ((wasIn !== null && named.groupCodes.has(wasIn)) || (willBeIn !== null && named.groupCodes.has(willBeIn))) {
          const field = after.sumOfGroup !== line.sumOfGroup ? "sumOfGroup" : after.groupCode !== line.groupCode ? "groupCode" : "active";
          return { ok: false as const, errors: { [field]: "in_scheme" } };
        }
      }
      await tx
        .update(s.targetLines)
        .set({
          code,
          nameAr,
          nameEn,
          nameUr,
          unit: input.unit,
          kind: input.kind,
          sort: input.sort ?? line.sort,
          active: input.active ?? line.active,
          ...grouping,
          updatedAt: new Date(),
        })
        .where(and(eq(s.targetLines.id, line.id), eq(s.targetLines.companyId, ctx.companyId)));
      return { ok: true as const, id: line.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, errors: { code: "taken" } };
    throw e;
  }
}

/**
 * Turns a line of the caller's company off or on. Its figures stay; reps stop seeing it while it is off.
 * Turning it off is refused (`in_scheme`) while a published scheme of this or a later month names it.
 */
export async function setLineActive(ctx: Ctx, id: string, active: boolean, opts: LineOpts = {}): Promise<LineActionResult> {
  assertRole(ctx, ["admin"]);
  return ctx.db.transaction(async (tx) => {
    // The row lock takes turns with a scheme publish, which locks the lines it names before validating.
    const [line] = await tx
      .select({ id: s.targetLines.id, kind: s.targetLines.kind, groupCode: s.targetLines.groupCode, sumOfGroup: s.targetLines.sumOfGroup })
      .from(s.targetLines)
      .where(and(eq(s.targetLines.id, String(id)), eq(s.targetLines.companyId, ctx.companyId)))
      .for("update");
    if (!line) return { ok: false as const, error: "not_found" as const };
    if (!active && (await namedByCurrentScheme(tx as unknown as Db, ctx.companyId, line, opts.today ?? currentDay(ctx.timeZone)))) {
      return { ok: false as const, error: "in_scheme" as const };
    }
    await tx
      .update(s.targetLines)
      .set({ active, updatedAt: new Date() })
      .where(and(eq(s.targetLines.id, line.id), eq(s.targetLines.companyId, ctx.companyId)));
    return { ok: true as const };
  });
}

/** Moves a line one place up or down among the caller's company lines (the order reps see). */
export async function moveLine(ctx: Ctx, id: string, direction: "up" | "down"): Promise<LineActionResult> {
  assertRole(ctx, ["admin"]);
  return ctx.db.transaction(async (tx) => {
    // Lock the company's lines so two moves at once take turns instead of overwriting each other.
    // LOCK ORDER: target_lines rows are always locked in id order (here, and in the scheme code that
    // locks the lines a scheme names), so two transactions cannot wait on each other. The display
    // order (sort, id) is read afterwards, inside the same transaction.
    await tx
      .select({ id: s.targetLines.id, sort: s.targetLines.sort })
      .from(s.targetLines)
      .where(eq(s.targetLines.companyId, ctx.companyId))
      .orderBy(asc(s.targetLines.id))
      .for("update");
    // The display order, as the database orders it (collation included), derived after the locked read.
    const rows = await tx
      .select({ id: s.targetLines.id, sort: s.targetLines.sort })
      .from(s.targetLines)
      .where(eq(s.targetLines.companyId, ctx.companyId))
      .orderBy(asc(s.targetLines.sort), asc(s.targetLines.id));
    const index = rows.findIndex((r) => r.id === String(id));
    if (index < 0) return { ok: false as const, error: "not_found" as const };
    const order = rows.map((r) => r.id);
    const swapWith = direction === "up" ? index - 1 : index + 1;
    if (swapWith >= 0 && swapWith < order.length) [order[index], order[swapWith]] = [order[swapWith]!, order[index]!];
    // Renumber 1..n so equal or gappy order values cannot make a move do nothing.
    for (const [position, lineId] of order.entries()) {
      const sort = position + 1;
      if (rows.find((r) => r.id === lineId)!.sort === sort) continue;
      await tx
        .update(s.targetLines)
        .set({ sort, updatedAt: new Date() })
        .where(and(eq(s.targetLines.id, lineId), eq(s.targetLines.companyId, ctx.companyId)));
    }
    return { ok: true as const };
  });
}

/**
 * Creates the standard beverage (185, 250, 320 ml) and food lines the company does not have yet
 * (`missingStandardLines`); safe to press twice. Returns the codes created.
 */
export async function createStandardLines(ctx: Ctx): Promise<{ created: string[] }> {
  assertRole(ctx, ["admin"]);
  const existing = await ctx.db
    .select({ code: s.targetLines.code, active: s.targetLines.active, kind: s.targetLines.kind, groupCode: s.targetLines.groupCode, sizeMl: s.targetLines.sizeMl })
    .from(s.targetLines)
    .where(eq(s.targetLines.companyId, ctx.companyId));
  const created: string[] = [];
  for (const std of missingStandardLines(existing)) {
    const r = await saveLine(ctx, { ...std });
    if (r.ok) created.push(std.code);
  }
  return { created };
}
