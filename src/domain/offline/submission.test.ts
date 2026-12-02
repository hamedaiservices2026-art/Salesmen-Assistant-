import { describe, expect, it } from "vitest";
import { isStale, isSubmissionKey } from "./submission";

describe("isSubmissionKey", () => {
  it("accepts a UUID and other 16 to 64 character keys of letters, digits, - and _", () => {
    expect(isSubmissionKey("0b8f8f0e-2f6c-4f43-9a4e-2f1f0a3c9d11")).toBe(true);
    expect(isSubmissionKey("a".repeat(16))).toBe(true);
    expect(isSubmissionKey("a".repeat(64))).toBe(true);
  });
  it("refuses anything else", () => {
    for (const bad of ["", "short", "a".repeat(65), "has space in it 123", "<script>alert(1)</script>", 42, null, undefined]) {
      expect(isSubmissionKey(bad)).toBe(false);
    }
  });
});

describe("isStale: the server's close changed since the phone saw it", () => {
  const at = new Date("2026-11-14T15:00:00.123Z");
  it("no close on the server: never stale", () => {
    expect(isStale(null, null)).toBe(false);
    expect(isStale(null, at.toISOString())).toBe(false);
  });
  it("the phone saw no close (or composed it offline) but a confirmed one exists now: stale", () => {
    expect(isStale({ status: "confirmed", updatedAt: at }, null)).toBe(true);
  });
  it("an admin upload's unconfirmed close is not the rep's work: the queued close goes on (the admin's lines still win)", () => {
    expect(isStale({ status: "draft", updatedAt: at }, null)).toBe(false);
  });
  it("the phone saw exactly this version: not stale; a later save: stale; an unreadable stamp: stale", () => {
    expect(isStale({ status: "confirmed", updatedAt: at }, at.toISOString())).toBe(false);
    expect(isStale({ status: "confirmed", updatedAt: new Date(at.getTime() + 1) }, at.toISOString())).toBe(true);
    expect(isStale({ status: "confirmed", updatedAt: at }, "yesterday")).toBe(true);
  });
});
