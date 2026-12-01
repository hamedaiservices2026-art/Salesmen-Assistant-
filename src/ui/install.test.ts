import { describe, expect, it } from "vitest";
import { installPlatform, INSTALL_DISMISS_KEY, readDismissed, writeDismissed, isStandalone } from "./install";

describe("installPlatform: which steps the install guide shows", () => {
  it("iPhone and iPad Safari (also iPadOS that says Macintosh but has touch)", () => {
    expect(installPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", 5)).toBe("ios");
    expect(installPlatform("Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)", 5)).toBe("ios");
    expect(installPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15", 5)).toBe("ios");
  });
  it("Android Chrome", () => {
    expect(installPlatform("Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36", 5)).toBe("android");
  });
  it("anything else (a desktop) gets both", () => {
    expect(installPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15", 0)).toBe("other");
    expect(installPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0", 0)).toBe("other");
  });
});

describe("dismissal is remembered on the phone, and storage failures never break the page", () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  it("reads false until written", () => {
    const s = store();
    expect(readDismissed(s)).toBe(false);
    writeDismissed(s);
    expect(s.m.get(INSTALL_DISMISS_KEY)).toBe("1");
    expect(readDismissed(s)).toBe(true);
  });
  it("a throwing or missing storage reads as not dismissed and writes nothing", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readDismissed(broken)).toBe(false);
    expect(() => writeDismissed(broken)).not.toThrow();
    expect(readDismissed(null)).toBe(false);
    expect(() => writeDismissed(null)).not.toThrow();
  });
});

describe("isStandalone: already opened from the Home Screen", () => {
  it("display-mode standalone, or iOS navigator.standalone", () => {
    expect(isStandalone({ matchMedia: (q: string) => ({ matches: q === "(display-mode: standalone)" }), navigator: {} })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), navigator: { standalone: true } })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), navigator: {} })).toBe(false);
    expect(isStandalone({ navigator: {} })).toBe(false);
  });
});
