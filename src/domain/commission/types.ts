import type { ISODate } from "../calendar";

/** hold: a count as of a date (coverage); never extrapolated by the projection. */
export type Metric = { target: number; achieved: number; hold?: boolean };
export type SchemeInput = {
  lines: Record<string, Metric>;
  focus: Record<string, { achieved: number }>; // already limited to each item's date window
  /** Category code → its line ids, for `group:<code>` references (see `groups.ts`). Optional: a scheme naming only lines never reads it. */
  groups?: Record<string, string[]>;
  /**
   * Category code → the rep's own category target for the month (plan 4 B2), when the admin set one
   * apart from the sum of its lines. Optional: a category without one is the sum of its lines' targets.
   */
  groupTargets?: Record<string, number>;
};
export type Pay = { kind: "fixed"; amount: number } | { kind: "pct_of_achieved"; bps: number };
export type LeafCondition =
  | { kind: "line_pct_at_least"; lineId: string; minPct: number }
  | { kind: "focus_at_least"; focusItemId: string; min: number };
export type Condition = LeafCondition | { kind: "all"; conditions: LeafCondition[] };
/** Optional English and Urdu labels; `label` is the Arabic label and the fallback. */
type Labels = { label: string; labelEn?: string; labelUr?: string };
/** A component's or leaf's `lineId` is a line id or a category reference `group:<code>` (`groups.ts`). */
export type Component =
  | ({ id: string; type: "tiered"; lineId: string; tiers: { minPct: number; pay: Pay }[] } & Labels)
  | ({
      id: string;
      type: "per_unit";
      lineId: string;
      rate: { kind: "per_case"; amount: number } | { kind: "pct_of_value"; bps: number };
      abovePct?: number;
    } & Labels)
  | ({ id: string; type: "bonus"; condition: Condition; amount: number; startsOn: string; endsOn: string } & Labels)
  | ({ id: string; type: "gate"; condition: Condition; appliesTo: string[] } & Labels)
  /**
   * When the condition is met, the listed paying components (tiered, per_unit, bonus) are paid
   * `factorTenths ÷ 10` times their own amount (20 = double, 15 = one and a half). The extra is its
   * own result row. Several met multipliers on one component do not stack: the largest factor wins.
   */
  | ({ id: string; type: "multiplier"; condition: Condition; factorTenths: number; appliesTo: string[] } & Labels)
  /**
   * The most the listed paying components (with their multiplier extras) may pay together, or, with
   * no `appliesTo`, the most the whole scheme may pay. What is above it is a negative result row, so
   * the amount lost is always shown. Caps are applied after multipliers, component caps before the
   * whole-scheme cap.
   */
  | ({ id: string; type: "cap"; amount: number; appliesTo?: string[] } & Labels);
export type Scheme = { id: string; name: string; components: Component[] };
/** One leaf of a condition, as evaluated. */
export type ConditionPart = {
  lineId?: string;
  focusItemId?: string;
  pct?: number;
  minPct?: number;
  achieved: number;
  needed: number | null;
  met: boolean;
};
export type ComponentResult = {
  componentId: string;
  label: string;
  amount: number;
  reason:
    | "tier"
    | "below_first_tier"
    | "rate"
    | "below_threshold"
    | "bonus_met"
    | "bonus_not_met"
    | "bonus_expired"
    | "bonus_not_started"
    | "blocked_by_gate"
    | "no_target"
    | "multiplier_met"
    | "multiplier_not_met"
    | "capped"
    | "under_cap";
  detail: {
    lineId?: string;
    focusItemId?: string;
    pct?: number;
    tierMinPct?: number;
    achieved?: number;
    needed?: number;
    gap?: number; // max(0, needed − achieved), set wherever needed is set
    gateId?: string;
    parts?: ConditionPart[]; // an `all` condition: one entry per leaf, in order
    startsOn?: ISODate; // bonus_not_started
    endsOn?: ISODate; // bonus_expired
    factorTenths?: number; // multiplier_*: the factor × 10
    base?: number; // multiplier_met: the amount the factor was applied to; capped/under_cap: the amount before the cap
    cap?: number; // capped/under_cap: the maximum
    lost?: number; // capped: the amount above the maximum that is not paid (the row's amount is −lost)
    scope?: "scheme" | "components"; // capped/under_cap
  };
};
export type EvalOptions = { asOf?: ISODate };
export type Evaluation = { total: number; results: ComponentResult[] }; // gates are not in results; a cap row can be negative
export type NearestWin = {
  componentId: string;
  label: string;
  lineId?: string;
  focusItemId?: string;
  gap: number;
  gain: number;
} | null;
