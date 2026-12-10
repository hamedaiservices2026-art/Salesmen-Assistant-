"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { InviteLinkPanel } from "@/ui/admin/InviteLinkPanel";
import { secondaryButton } from "@/ui/admin/form-styles";
import { issueAdminLinkAction, type LinkState } from "./actions";

/** The owner's "new sign-in link" for one admin; the link is shown once, in the page only. */
export function AdminLinkButton({ userId, name }: { userId: string; name: string }) {
  const t = useTranslations("admin");
  const [state, action, pending] = useActionState<LinkState, FormData>(issueAdminLinkAction, {});
  return (
    <div className="flex flex-col gap-2">
      <form action={action}>
        <input type="hidden" name="userId" value={userId} />
        <button type="submit" disabled={pending} className={secondaryButton}>
          {t("access.newLink")}
        </button>
      </form>
      {state.error && (
        <p role="alert" className="m-0 text-[13px] text-alert">
          {t(`access.errors.${state.error}`)}
        </p>
      )}
      {state.path && (
        <InviteLinkPanel
          title={t("users.invite.resetTitle", { name })}
          body={t("users.invite.resetBody", { kind: "password" })}
          path={state.path}
          linkLabel={t("users.invite.linkLabel")}
          copyLabel={t("users.invite.copy")}
          copiedLabel={t("users.invite.copied")}
        />
      )}
    </div>
  );
}
