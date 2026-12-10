"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/server/auth/guard";
import { erasePersonalData } from "@/server/ops/erase";
import { setRetention } from "@/server/ops/retention";

// The caller's company and role come from the session; the person's id is checked against it.

const text = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

export async function setRetentionAction(form: FormData): Promise<void> {
  const ctx = await requireRole(["admin"]);
  const r = await setRetention(ctx, { draftDays: text(form, "draftDays"), usageDays: text(form, "usageDays"), errorDays: text(form, "errorDays") });
  revalidatePath("/admin/privacy");
  redirect(r.ok ? "/admin/privacy?saved=1" : "/admin/privacy?invalid=1");
}

export async function eraseAction(form: FormData): Promise<void> {
  const ctx = await requireRole(["admin"]);
  const r = await erasePersonalData(ctx, text(form, "userId"), text(form, "confirm"));
  revalidatePath("/admin/privacy");
  revalidatePath("/admin/users");
  redirect(r.ok ? "/admin/privacy?erased=1" : `/admin/privacy?eraseError=${r.error}`);
}
