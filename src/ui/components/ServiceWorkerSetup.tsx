"use client";

import { useEffect } from "react";

/**
 * Registers the service worker (`public/sw.js`, versioned by build so each release gets a fresh
 * cache) when `enabled` (production builds), and asks it once per visit to refresh the offline page (so it
 * follows a language change). A browser without service workers simply never gets the offline page.
 */
export function ServiceWorkerSetup({ version, enabled }: { version: string; enabled: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    try {
      if (!("serviceWorker" in navigator)) return;
      navigator.serviceWorker
        .register(`/sw.js?v=${encodeURIComponent(version)}`, { scope: "/" })
        .then((reg) => {
          if (navigator.onLine) reg.active?.postMessage({ type: "refresh-shell" });
        })
        .catch(() => undefined);
    } catch {
      // not available in this browser
    }
  }, [version, enabled]);
  return null;
}
