"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/server/auth/guard";
import { invitePath } from "@/server/auth/invites";
import { issueAdminLink, setAccountActive, signOutEverywhere } from "@/server/ops/access";

// Every action takes only the form: who acts, and on which company, comes from the session
// (`requireRole`); the target id is checked against the caller's scope by the server function.

const text = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

export async function signOutEverywhereAction(form: FormData): Promise<void> {
  const ctx = await requireRole(["admin", "owner"]);
  const r = await signOutEverywhere(ctx, text(form, "userId"));
  revalidatePath("/admin/access");
  redirect(r.ok ? "/admin/access?done=signedOut" : `/admin/access?error=${r.error}`);
}

export async function setAccountActiveAction(form: FormData): Promise<void> {
  const ctx = await requireRole(["admin", "owner"]);
  const active = text(form, "active") === "true";
  const r = await setAccountActive(ctx, text(form, "userId"), active);
  revalidatePath("/admin/access");
  redirect(r.ok ? `/admin/access?done=${active ? "enabled" : "disabled"}` : `/admin/access?error=${r.error}`);
}

export type LinkState = { path?: string; error?: "not_found" };

/** The owner's new sign-in link for an admin, shown once on the page (never put in a URL). */
export async function issueAdminLinkAction(_prev: LinkState, form: FormData): Promise<LinkState> {
  const ctx = await requireRole(["owner"]);
  const r = await issueAdminLink(ctx, text(form, "userId"));
  if (!r.ok) return { error: r.error };
  revalidatePath("/admin/access");
  return { path: invitePath("admin", r.token) };
}
