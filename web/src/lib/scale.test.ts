import { describe, expect, it } from "vitest";
import { ticksTo, timeTicks } from "./scale";

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 14).getTime() / 1000;
const labels = (from: number, to: number, count?: number) => timeTicks(from, to, count).map((t) => t.label);

describe("chart ticks", () => {
  it("are round numbers that cover the data", () => {
    expect(ticksTo(5360)).toEqual([0, 2000, 4000, 6000]);
    expect(ticksTo(4000)).toEqual([0, 1000, 2000, 3000, 4000]);
    expect(ticksTo(0)).toEqual([0, 1]);
  });

  it("are days for a short range and months for a long one", () => {
    expect(labels(at(2026, 12, 6), at(2026, 12, 13), 4)).toEqual(["Dec 7", "Dec 9", "Dec 11", "Dec 13"]);
    expect(labels(at(2026, 12, 6), at(2027, 12, 1))).toEqual(["2027", "Mar", "May", "Jul", "Sep", "Nov"]);
  });

  it("stay within the range and the count over many years", () => {
    for (const years of [2, 5, 9, 20]) {
      const to = at(2026 + years, 6, 1);
      const ticks = timeTicks(at(2026, 12, 6), to);
      expect(ticks.length).toBeGreaterThan(0);
      expect(ticks.length).toBeLessThanOrEqual(7);
      expect(ticks.every((t) => t.time >= at(2026, 12, 6) && t.time <= to)).toBe(true);
    }
  });
});
