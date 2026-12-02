import { describe, expect, it } from "vitest";
import { cronAuthorized } from "./cron-auth";

const SECRET = "cron-secret-0123456789abcdef";

describe("cronAuthorized", () => {
  it("accepts exactly the bearer secret", () => {
    expect(cronAuthorized(`Bearer ${SECRET}`, SECRET)).toBe(true);
  });
  it("refuses anything else, and everything when no usable secret is set", () => {
    for (const h of [null, "", SECRET, `Bearer ${SECRET}x`, `bearer ${SECRET}`, `Bearer ${SECRET.slice(0, -1)}`, "Bearer "]) expect(cronAuthorized(h, SECRET)).toBe(false);
    expect(cronAuthorized(`Bearer ${SECRET}`, undefined)).toBe(false);
    expect(cronAuthorized("Bearer short", "short")).toBe(false);
    expect(cronAuthorized("Bearer ", "")).toBe(false);
  });
});
