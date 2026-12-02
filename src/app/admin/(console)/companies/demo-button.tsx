"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { InviteLinkPanel } from "@/ui/admin/InviteLinkPanel";
import { createDemoCompanyAction, type DemoFormState } from "./demo-actions";

/** The owner's one button for the separate "Demo – Pepsi" company; its invite links are shown once, here. */
export function DemoCompanyButton({ exists }: { exists: boolean }) {
  const t = useTranslations("admin.companies.demo");
  const [state, action, pending] = useActionState<DemoFormState>(createDemoCompanyAction, {});
  const done = state.done;
  return (
    <div className="flex flex-col gap-3 px-5 pb-5">
      <p className="m-0 text-sm text-ink-2">{t("body")}</p>
      <form action={action}>
        <button
          type="submit"
          disabled={pending}
          className="inline-flex min-h-11 items-center rounded-[10px] bg-brand px-5 text-[15px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          {pending ? t("working") : exists || done ? t("again") : t("create")}
        </button>
      </form>
      {state.error && (
        <p role="alert" className="m-0 text-[14px] text-alert">
          {t(`errors.${state.error}`)}
        </p>
      )}
      {done && (
        <div role="status" className="flex flex-col gap-3">
          <p className="m-0 text-[14px] font-semibold text-ink">
            {done.created ? t("created") : t("existed")} {t("days", { done: done.closes.done, total: done.closes.total })}
          </p>
          {done.closes.done < done.closes.total && <p className="m-0 text-[13.5px] text-alert">{t("more")}</p>}
          {done.links.map((l) => (
            <InviteLinkPanel
              key={l.login}
              title={`${t(`role.${l.role}` as never)}: ⁨${l.name}⁩ (${l.login})`}
              body={t("linkBody")}
              path={l.path}
              linkLabel={t("linkLabel")}
              copyLabel={t("copy")}
              copiedLabel={t("copied")}
            />
          ))}
        </div>
      )}
    </div>
  );
}
