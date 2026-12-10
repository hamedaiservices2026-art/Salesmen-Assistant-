// Category references (plan 4 B1). A component's `lineId` (and a condition leaf's) may name a
// category instead of one line: `group:<code>`, e.g. `group:beverage`. Its metric is the sum of the
// targets and of the achieved of the category's lines, as listed in `SchemeInput.groups` (the
// month's own lines: the active ones for the current month, all of them for a past month).
//
// Stored format: scheme components are JSON. A plain line id (format 1) keeps its meaning; a
// `group:` reference (format 2) is a strict addition. A line id never contains ":" (ids are
// `${companyId}-${code}` with a UUID company and a `[a-z0-9_-]` code, or a UUID), so the prefix
// cannot clash with a line, and schemes stored before categories need no migration.

import type { Metric, SchemeInput } from "./types";

export const GROUP_REF_PREFIX = "group:";

export function groupRef(code: string): string {
  return `${GROUP_REF_PREFIX}${code}`;
}

/** The category code a reference names, or null for a plain line id. */
export function groupCodeOf(id: string): string | null {
  if (!id.startsWith(GROUP_REF_PREFIX)) return null;
  const code = id.slice(GROUP_REF_PREFIX.length);
  return code === "" ? null : code;
}

/**
 * The metric behind a reference: the line's own, or for a category the sum of its lines (a line
 * without a row adds nothing; an explicit 0 target adds 0). A category's target is its own target
 * (`SchemeInput.groupTargets`, plan 4 B2) when one is set, a 0 included; its achieved is always the
 * sum of its lines. A metric stored under the reference itself wins (the nearest-win search sets one
 * to try a category threshold). Unknown: 0 and 0.
 */
export function metricOf(input: SchemeInput, id: string): Metric {
  const own = Object.hasOwn(input.lines, id) ? input.lines[id] : undefined;
  if (own) return own;
  const code = groupCodeOf(id);
  const members = code !== null && input.groups && Object.hasOwn(input.groups, code) ? input.groups[code] : undefined;
  if (!members) return { target: 0, achieved: 0 };
  let target = 0;
  let achieved = 0;
  for (const m of members) {
    const l = Object.hasOwn(input.lines, m) ? input.lines[m] : undefined;
    if (!l) continue;
    target += l.target;
    achieved += l.achieved;
  }
  const set = input.groupTargets && Object.hasOwn(input.groupTargets, code!) ? input.groupTargets[code!] : undefined;
  return { target: typeof set === "number" && Number.isSafeInteger(set) ? set : target, achieved };
}
