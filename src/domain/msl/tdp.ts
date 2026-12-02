// TDP arithmetic. All integer: a percentage is held in hundredths of a percent (94.87% = 9487) and
// a required percentage in basis points of the same scale (95% = 9500). Pure and client-safe.

import { westernDigits } from "@/domain/digits";

/** 95.00%: the default required TDP until the owner sets his own. */
export const DEFAULT_REQUIRED_BP = 9500;
export const MAX_BP = 10_000;

/**
 * TDP% of `actual` out of `target` in hundredths of a percent, rounded half up, as the handheld
 * prints it with two decimals: 74/78 = 94.8717… → 9487 (94.87%), 30/32 → 9375, 111/117 → 9487.
 * (For these figures rounding and truncating agree; half-up is the usual printer rule.) Null when
 * the target is 0 or less: there is no percentage of nothing.
 */
export function tdpHundredths(actual: number, target: number): number | null {
  if (!Number.isInteger(actual) || !Number.isInteger(target) || target <= 0) return null;
  const a = Math.max(0, actual);
  return Math.floor((2 * a * 10_000 + target) / (2 * target));
}

/** How many of `target` SKUs must be bought to reach `requiredBp`: ceil(required × target). 0 for no target. */
export function requiredCount(requiredBp: number, target: number): number {
  if (!Number.isInteger(target) || target <= 0) return 0;
  const bp = Math.min(MAX_BP, Math.max(0, Math.trunc(requiredBp)));
  return Math.ceil((bp * target) / 10_000);
}

/**
 * Additional MSL SKUs needed to reach `requiredBp`: ceil(required × target) − actual, never
 * negative. 78 SKUs at 95% → 75 must be bought; with 74 bought, 1 more.
 */
export function neededFor(requiredBp: number, target: number, actual: number): number {
  return Math.max(0, requiredCount(requiredBp, target) - Math.max(0, Math.trunc(actual)));
}

/** "94.87%", "100%", "95%", "93.5%": two decimals at most, trailing zeros dropped, Western digits. */
export function formatHundredths(h: number): string {
  const sign = h < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(h));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  if (frac === 0) return `${sign}${whole}%`;
  const f = String(frac).padStart(2, "0").replace(/0$/, "");
  return `${sign}${whole}.${f}%`;
}

/**
 * A percentage as the handheld prints it ("94.87%", "100%", "94,87 %") in hundredths, or null when
 * it is not one. Used to cross-check what was read against the counts.
 */
export function parsePercentText(text: unknown): number | null {
  if (typeof text !== "string" && typeof text !== "number") return null;
  const s = westernDigits(String(text)).replace(/[%٪\s]/g, "").replace(/[,\u066b]/, ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  const h = Number(w) * 100 + Number(f.padEnd(2, "0"));
  return h <= 10_000 ? h : null;
}

/** The admin's "required TDP %" field ("95", "92.5", "٩٥") in basis points; null unless 0 to 100 with at most 2 decimals. */
export function parseRequiredPct(text: unknown): number | null {
  return parsePercentText(text);
}
