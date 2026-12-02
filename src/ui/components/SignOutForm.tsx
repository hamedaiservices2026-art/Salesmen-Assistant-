"use client";

import { clearAllDrafts } from "@/ui/draft-store";
import { clearOffline } from "@/ui/offline-store";

/**
 * The sign-out form: signing out also drops every stored close draft of this browser tab and the
 * phone's offline storage (closes waiting to be sent, kept photos, the form layout): they are the
 * rep's own figures and must not outlive his session. A session that merely expires keeps them;
 * they are stored per user, so another rep never sees or sends them.
 */
export function SignOutForm({ action, className, children }: { action: () => Promise<void>; className?: string; children: React.ReactNode }) {
  return (
    <form
      action={action}
      className={className}
      onSubmit={() => {
        try {
          clearAllDrafts(window.sessionStorage);
        } catch {
          // storage may be blocked
        }
        // Started before the request leaves; the browser finishes it even while the page changes.
        void clearOffline();
      }}
    >
      {children}
    </form>
  );
}
