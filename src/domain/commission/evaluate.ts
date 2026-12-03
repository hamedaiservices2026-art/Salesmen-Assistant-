import type {
  Component,
  ComponentResult,
  Condition,
  ConditionPart,
  EvalOptions,
  Evaluation,
  LeafCondition,
  Pay,
  Scheme,
  SchemeInput,
} from "./types";
import { metricOf } from "./groups";

// Integer helpers. Inputs are non-negative integers; BigInt keeps intermediate products exact.
// (BigInt() rather than literals: the compile target predates ES2020.)
const TWO = BigInt(2);
const HUNDRED = BigInt(100);

/** round(a × b ÷ c), half up, for non-negative integers and c > 0. */
export function mulDivRound(a: number, b: number, c: number): number {
  const n = BigInt(a) * BigInt(b);
  const d = BigInt(c);
  return Number((TWO * n + d) / (TWO * d));
}

/**
 * achieved × rate for a per-case rate, exact through BigInt. A product that is not a safe integer is
 * refused (RangeError) instead of being returned as a rounded double.
 */
export function perCaseAmount(achieved: number, rate: number): number {
  const product = BigInt(achieved) * BigInt(rate);
  if (product > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("per-case commission is too large to compute exactly");
  return Number(product);
}

/** floor(achieved × 100 ÷ target); null when target ≤ 0. */
export function pctOf(achieved: number, target: number): number | null {
  if (target <= 0) return null;
  return Number((BigInt(achieved) * HUNDRED) / BigInt(target));
}

/** ceil(minPct × target ÷ 100): the smallest achieved whose percent reaches minPct. */
export function neededForPct(minPct: number, target: number): number {
  return Number((BigInt(minPct) * BigInt(target) + BigInt(99)) / HUNDRED);
}

/** A line's metric, or a category's (`group:<code>`: the sum of its lines). */
function line(input: SchemeInput, lineId: string) {
  return metricOf(input, lineId);
}

function focusAchieved(input: SchemeInput, focusItemId: string): number {
  return input.focus[focusItemId]?.achieved ?? 0;
}

/** One leaf condition, with the metric behind it. `needed` is null for a line with no target. */
export function checkLeaf(leaf: LeafCondition, input: SchemeInput): ConditionPart {
  if (leaf.kind === "focus_at_least") {
    const achieved = focusAchieved(input, leaf.focusItemId);
    return { focusItemId: leaf.focusItemId, achieved, needed: leaf.min, met: achieved >= leaf.min };
  }
  const { target, achieved } = line(input, leaf.lineId);
  const pct = pctOf(achieved, target);
  if (pct === null) return { lineId: leaf.lineId, minPct: leaf.minPct, achieved, needed: null, met: false };
  return {
    lineId: leaf.lineId,
    pct,
    minPct: leaf.minPct,
    achieved,
    needed: neededForPct(leaf.minPct, target),
    met: pct >= leaf.minPct,
  };
}

/**
 * Whether a condition holds. A leaf carries its own metric; an `all` condition is met when every
 * leaf is met and lists each leaf in `parts`, in order.
 */
export function checkCondition(
  condition: Condition,
  input: SchemeInput,
): { met: boolean; leaf?: ConditionPart; parts?: ConditionPart[] } {
  if (condition.kind === "all") {
    const parts = condition.conditions.map((c) => checkLeaf(c, input));
    return { met: parts.length > 0 && parts.every((p) => p.met), parts };
  }
  const leaf = checkLeaf(condition, input);
  return { met: leaf.met, leaf };
}

function payAmount(pay: Pay, achieved: number): number {
  return pay.kind === "fixed" ? pay.amount : mulDivRound(achieved, pay.bps, 10000);
}

/** needed and gap = max(0, needed − achieved), for a detail that states what is needed. */
function neededDetail(needed: number, achieved: number): { needed: number; gap: number } {
  return { needed, gap: Math.max(0, needed - achieved) };
}

function conditionDetail(condition: Condition): { lineId?: string; focusItemId?: string } {
  if (condition.kind === "all") return {};
  return condition.kind === "focus_at_least" ? { focusItemId: condition.focusItemId } : { lineId: condition.lineId };
}

/** What a result says about its condition: the leaf's metric, or every leaf of an `all`. */
function conditionResultDetail(condition: Condition, check: ReturnType<typeof checkCondition>): ComponentResult["detail"] {
  if (check.parts) return { parts: check.parts };
  const leaf = check.leaf!;
  return {
    ...conditionDetail(condition),
    achieved: leaf.achieved,
    ...(leaf.needed === null ? {} : neededDetail(leaf.needed, leaf.achieved)),
    ...(leaf.pct === undefined ? {} : { pct: leaf.pct }),
  };
}

function evaluateComponent(
  c: Paying,
  input: SchemeInput,
  opts: EvalOptions,
): Omit<ComponentResult, "componentId" | "label"> {
  switch (c.type) {
    case "tiered": {
      const { target, achieved } = line(input, c.lineId);
      const pct = pctOf(achieved, target);
      if (pct === null) return { amount: 0, reason: "no_target", detail: { lineId: c.lineId, achieved } };
      let best: (typeof c.tiers)[number] | undefined;
      for (const t of c.tiers) if (t.minPct <= pct && (!best || t.minPct > best.minPct)) best = t;
      if (!best) {
        const first = c.tiers.length ? Math.min(...c.tiers.map((t) => t.minPct)) : undefined;
        return {
          amount: 0,
          reason: "below_first_tier",
          detail: {
            lineId: c.lineId,
            pct,
            achieved,
            ...(first === undefined ? {} : { tierMinPct: first, ...neededDetail(neededForPct(first, target), achieved) }),
          },
        };
      }
      return {
        amount: payAmount(best.pay, achieved),
        reason: "tier",
        detail: { lineId: c.lineId, pct, tierMinPct: best.minPct, achieved },
      };
    }
    case "per_unit": {
      const { target, achieved } = line(input, c.lineId);
      const pct = pctOf(achieved, target);
      const pctDetail = pct === null ? {} : { pct };
      if (c.abovePct !== undefined) {
        if (pct === null) return { amount: 0, reason: "no_target", detail: { lineId: c.lineId, achieved } };
        if (pct < c.abovePct)
          return {
            amount: 0,
            reason: "below_threshold",
            detail: {
              lineId: c.lineId,
              pct,
              achieved,
              tierMinPct: c.abovePct,
              ...neededDetail(neededForPct(c.abovePct, target), achieved),
            },
          };
      }
      const amount = c.rate.kind === "per_case" ? perCaseAmount(achieved, c.rate.amount) : mulDivRound(achieved, c.rate.bps, 10000);
      return { amount, reason: "rate", detail: { lineId: c.lineId, achieved, ...pctDetail } };
    }
    case "bonus": {
      const check = checkCondition(c.condition, input);
      const detail = conditionResultDetail(c.condition, check);
      // A met bonus pays whatever the date; an unmet one outside its window says which side it is on.
      if (check.met) return { amount: c.amount, reason: "bonus_met", detail };
      if (opts.asOf !== undefined && opts.asOf > c.endsOn)
        return { amount: 0, reason: "bonus_expired", detail: { ...detail, endsOn: c.endsOn } };
      if (opts.asOf !== undefined && opts.asOf < c.startsOn)
        return { amount: 0, reason: "bonus_not_started", detail: { ...detail, startsOn: c.startsOn } };
      const noTarget = (check.parts ?? [check.leaf!]).find((p) => p.lineId !== undefined && p.needed === null);
      if (noTarget) return { amount: 0, reason: "no_target", detail: { ...detail, lineId: noTarget.lineId } };
      return { amount: 0, reason: "bonus_not_met", detail };
    }
  }
}

/** The component types that pay an amount of their own; a gate, a multiplier or a cap acts on them. */
export const PAYING_TYPES = ["tiered", "per_unit", "bonus"] as const;
export type Paying = Extract<Component, { type: (typeof PAYING_TYPES)[number] }>;
export const isPaying = (c: Component): c is Paying => c.type === "tiered" || c.type === "per_unit" || c.type === "bonus";
type Multiplier = Extract<Component, { type: "multiplier" }>;
type Cap = Extract<Component, { type: "cap" }>;

/** A sum that must stay an exact integer; anything larger is refused like `perCaseAmount`. */
function safe(n: number): number {
  if (!Number.isSafeInteger(n)) throw new RangeError("commission is too large to compute exactly");
  return n;
}

/** A factor in tenths as text: 20 gives "2", 15 gives "1.5". */
export function factorText(factorTenths: number): string {
  return factorTenths % 10 === 0 ? String(factorTenths / 10) : `${Math.floor(factorTenths / 10)}.${factorTenths % 10}`;
}

/**
 * Evaluation order (each step reads only the steps before it):
 * 1. gates: a paying component listed by a failing gate pays 0 (`blocked_by_gate`);
 * 2. paying components (tiered, per_unit, bonus) on their own;
 * 3. multipliers: a met multiplier adds round((factor − 1) × amount) for each component it lists, as
 *    its own row; on a component listed by several met multipliers only the largest factor counts
 *    (the earlier one on a tie), so multipliers never stack;
 * 4. caps: a cap with `appliesTo` limits those components plus their multiplier extras; then a cap
 *    without `appliesTo` limits the running total of the whole scheme. The part above a cap is a
 *    negative row (`capped`), so nothing is lost silently.
 * Results keep the scheme's order (gates left out). Ids that a gate, multiplier or cap lists but the
 * scheme does not have (a carried scheme drops ended bonuses) are ignored.
 */
export function evaluateScheme(scheme: Scheme, input: SchemeInput, opts: EvalOptions = {}): Evaluation {
  const paying = new Set(scheme.components.filter(isPaying).map((c) => c.id));
  // 1. Gates first: a component protected by a failing gate is blocked regardless of its own result.
  const blockedBy = new Map<string, string>();
  for (const c of scheme.components) {
    if (c.type !== "gate" || checkCondition(c.condition, input).met) continue;
    for (const id of c.appliesTo) if (!blockedBy.has(id)) blockedBy.set(id, c.id);
  }

  // 2. Paying components.
  const byId = new Map<string, ComponentResult>();
  for (const c of scheme.components) {
    if (!isPaying(c)) continue;
    const gateId = blockedBy.get(c.id);
    if (gateId !== undefined) {
      const lineId = c.type === "bonus" ? conditionDetail(c.condition) : { lineId: c.lineId };
      byId.set(c.id, { componentId: c.id, label: c.label, amount: 0, reason: "blocked_by_gate", detail: { ...lineId, gateId } });
      continue;
    }
    byId.set(c.id, { componentId: c.id, label: c.label, ...evaluateComponent(c, input, opts) });
  }

  // 3. Multipliers: the winning factor of each component, then each multiplier's extra.
  const multipliers = scheme.components.filter((c): c is Multiplier => c.type === "multiplier");
  const checks = new Map(multipliers.map((m) => [m.id, checkCondition(m.condition, input)]));
  const winner = new Map<string, { id: string; factor: number }>();
  for (const m of multipliers) {
    if (!checks.get(m.id)!.met) continue;
    for (const target of new Set(m.appliesTo)) {
      if (!paying.has(target)) continue;
      const w = winner.get(target);
      if (!w || m.factorTenths > w.factor) winner.set(target, { id: m.id, factor: m.factorTenths });
    }
  }
  /** Each paying component's amount plus its multiplier extra: what a component cap limits. */
  const withExtra = new Map<string, number>();
  for (const [id, r] of byId) withExtra.set(id, r.amount);
  for (const m of multipliers) {
    const check = checks.get(m.id)!;
    // Always one part per leaf, so the sentence names each threshold (a single leaf too).
    const detail = { parts: check.parts ?? [check.leaf!], factorTenths: m.factorTenths };
    if (!check.met) {
      byId.set(m.id, { componentId: m.id, label: m.label, amount: 0, reason: "multiplier_not_met", detail });
      continue;
    }
    let base = 0;
    let extra = 0;
    for (const target of new Set(m.appliesTo)) {
      const r = byId.get(target);
      if (!r || winner.get(target)?.id !== m.id) continue;
      const more = safe(safe(mulDivRound(r.amount, m.factorTenths, 10)) - r.amount);
      base = safe(base + r.amount);
      extra = safe(extra + more);
      withExtra.set(target, safe(withExtra.get(target)! + more));
    }
    byId.set(m.id, { componentId: m.id, label: m.label, amount: extra, reason: "multiplier_met", detail: { ...detail, base } });
  }

  // 4. Caps: on components first, then on the whole scheme.
  const caps = scheme.components.filter((c): c is Cap => c.type === "cap");
  const capRow = (c: Cap, before: number, scope: "scheme" | "components"): ComponentResult => {
    const lost = Math.max(0, before - c.amount);
    return lost > 0
      ? { componentId: c.id, label: c.label, amount: -lost, reason: "capped", detail: { cap: c.amount, base: before, lost, scope } }
      : { componentId: c.id, label: c.label, amount: 0, reason: "under_cap", detail: { cap: c.amount, base: before, scope } };
  };
  for (const c of caps) {
    if (c.appliesTo === undefined) continue;
    let before = 0;
    for (const id of new Set(c.appliesTo)) if (paying.has(id)) before = safe(before + (withExtra.get(id) ?? 0));
    byId.set(c.id, capRow(c, before, "components"));
  }
  for (const c of caps) {
    if (c.appliesTo !== undefined) continue;
    let before = 0;
    for (const r of byId.values()) before = safe(before + r.amount);
    byId.set(c.id, capRow(c, before, "scheme"));
  }

  const results = scheme.components.flatMap((c) => byId.get(c.id) ?? []);
  return { total: safe(results.reduce((s, r) => s + r.amount, 0)), results };
}
