import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rateLimit";

describe("rate limiter", () => {
  it("allows the limit, says how long to wait, then allows again", () => {
    const check = createRateLimiter({ limit: 2, windowMs: 10_000 });
    expect([check("a", 0), check("a", 4_000), check("a", 5_000)]).toEqual([0, 0, 5]);
    expect(check("b", 5_000)).toBe(0); // separate visitors don't share a limit
    expect(check("a", 10_000)).toBe(0); // the first request has left the window
  });

  it("forgets the least recently seen visitor instead of growing forever", () => {
    const check = createRateLimiter({ limit: 1, windowMs: 10_000, maxKeys: 2 });
    check("a", 0);
    check("b", 1);
    check("c", 2);
    expect(check("c", 3)).toBeGreaterThan(0);
    expect(check("a", 3)).toBe(0);
  });
});
