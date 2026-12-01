// The "install the app" guide: which steps to show, whether the app already runs from the Home
// Screen, and the phone-local "do not show again". No React here, so it is tested on its own.

/** The brand colour used for the browser's theme colour and the manifest (tokens.css `--color-brand`). */
export const THEME_COLOR = "#0B4EA2";

export const INSTALL_DISMISS_KEY = "install-guide-dismissed";

export type InstallPlatform = "ios" | "android" | "other";

/**
 * iPhone / iPad (Safari: Share, Add to Home Screen), Android (Chrome: menu, Install app), or other
 * (both are shown). iPadOS reports a Mac user agent; a Mac with touch points is an iPad.
 */
export function installPlatform(userAgent: string, maxTouchPoints: number): InstallPlatform {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return "ios";
  if (/Android/i.test(userAgent)) return "android";
  return "other";
}

type MinimalStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** True once the rep closed the guide on this phone. Private mode or blocked storage reads as not dismissed. */
export function readDismissed(storage: MinimalStorage | null | undefined): boolean {
  try {
    return storage?.getItem(INSTALL_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remembers the dismissal on this phone; a storage that refuses is ignored (the card just shows again). */
export function writeDismissed(storage: MinimalStorage | null | undefined): void {
  try {
    storage?.setItem(INSTALL_DISMISS_KEY, "1");
  } catch {
    // Nothing to do: the guide is a convenience.
  }
}

type MinimalWindow = { matchMedia?: (query: string) => { matches: boolean }; navigator: { standalone?: boolean } };

/** Opened from the Home Screen already (Android/desktop display-mode, or iOS `navigator.standalone`). */
export function isStandalone(w: MinimalWindow): boolean {
  if (w.navigator.standalone === true) return true;
  try {
    return w.matchMedia?.("(display-mode: standalone)").matches === true;
  } catch {
    return false;
  }
}
