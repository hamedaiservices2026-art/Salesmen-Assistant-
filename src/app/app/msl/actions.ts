"use server";

import type { Analysis } from "@/domain/msl/recommend";
import type { MsiReview } from "@/domain/msl/review";
import { requireCtx } from "@/server/auth/guard";
import { confirmReview, markSold, reviewFromOutlet, searchOutlets, type OutletHit } from "@/server/msl/rep";

// The rep's MSL actions: each runs as the signed-in rep or supervisor, for his own company only.

export async function searchOutletsAction(q: string): Promise<OutletHit[]> {
  const ctx = await requireCtx();
  return searchOutlets(ctx, typeof q === "string" ? q : "");
}

export async function outletReviewAction(outletId: string): Promise<MsiReview | null> {
  const ctx = await requireCtx();
  return reviewFromOutlet(ctx, typeof outletId === "string" ? outletId : "");
}

export async function confirmReviewAction(review: unknown, source: unknown): Promise<{ ok: true; visitId: string; analysis: Analysis } | { ok: false; error: "empty" | "invalid" }> {
  const ctx = await requireCtx();
  return confirmReview(ctx, { review, source });
}

export async function markSoldAction(visitId: string, codes: unknown): Promise<{ ok: true; soldMsl: number } | { ok: false; error: "not_found" | "invalid" }> {
  const ctx = await requireCtx();
  return markSold(ctx, { visitId: typeof visitId === "string" ? visitId : "", codes });
}
