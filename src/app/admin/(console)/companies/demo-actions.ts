"use server";

import { revalidatePath } from "next/cache";
import { createDemoCompany, type DemoLink } from "@/server/admin/demo-company";
import { requireRole } from "@/server/auth/guard";

export type DemoFormState = {
  done?: { created: boolean; links: DemoLink[]; closes: { added: number; done: number; total: number } };
  error?: "login_taken" | "setup_failed";
};

/** Leaves room inside the page's 60 s limit for the reply; the button adds the rest of the sample days. */
const SAMPLE_DAYS_BUDGET_MS = 40_000;

/** Owner only (the role comes from the session; the form carries nothing). The links are returned once, never stored. */
export async function createDemoCompanyAction(): Promise<DemoFormState> {
  const ctx = await requireRole(["owner"]);
  const r = await createDemoCompany(ctx, { deadlineAt: Date.now() + SAMPLE_DAYS_BUDGET_MS });
  revalidatePath("/admin/companies");
  if (!r.ok) return { error: r.error };
  return { done: { created: r.created, links: r.links, closes: r.closes } };
}
