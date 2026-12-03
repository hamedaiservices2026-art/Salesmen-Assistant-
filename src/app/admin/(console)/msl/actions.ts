"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isMslCategory } from "@/domain/msl/category";
import { parseRequiredPct } from "@/domain/msl/tdp";
import { requireRole } from "@/server/auth/guard";
import { saveMslSettings, setSkuCategory } from "@/server/msl/catalog";

const optional = (v: FormDataEntryValue | null): number | null | "bad" => {
  const s = typeof v === "string" ? v.trim() : "";
  if (s === "") return null;
  return parseRequiredPct(s) ?? "bad";
};

/** The admin's required TDP (company, and optionally per category). */
export async function saveMslSettingsAction(form: FormData): Promise<void> {
  const ctx = await requireRole(["admin"]);
  const required = parseRequiredPct(String(form.get("required") ?? "").trim());
  const csd = optional(form.get("csd"));
  const water = optional(form.get("water"));
  const lrb = optional(form.get("lrb"));
  let ok = false;
  if (required !== null && csd !== "bad" && water !== "bad" && lrb !== "bad") {
    ok = (await saveMslSettings(ctx, { requiredBp: required, csdBp: csd, waterBp: water, lrbBp: lrb })).ok;
  }
  revalidatePath("/admin/msl");
  redirect(`/admin/msl?settings=${ok ? "saved" : "invalid"}`);
}

/** The admin sets one SKU's category ("" clears the admin's choice). */
export async function setSkuCategoryAction(form: FormData): Promise<void> {
  const ctx = await requireRole(["admin"]);
  const code = String(form.get("code") ?? "");
  const raw = form.get("category");
  const category = isMslCategory(raw) ? raw : null;
  await setSkuCategory(ctx, code, category);
  revalidatePath("/admin/msl");
  redirect("/admin/msl?map=saved#map");
}
