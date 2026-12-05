import { describe, expect, it } from "vitest";
import { countdown, parseUsd, pct, toDatetimeLocal, usd } from "./format";

describe("usd", () => {
  it("formats 6-decimal amounts", () => {
    expect(usd(1_500_000_000n)).toBe("$1,500.00");
    expect(usd(5_250_000n)).toBe("$5.25");
    expect(usd(-10_000_000n)).toBe("-$10.00");
  });
});

describe("parseUsd", () => {
  it("parses what people type", () => {
    expect(parseUsd("1,500")).toBe(1_500_000_000n);
    expect(parseUsd("$12.5")).toBe(12_500_000n);
    expect(parseUsd("0.000001")).toBe(1n);
  });

  it("rejects junk", () => {
    expect(parseUsd("abc")).toBeNull();
    expect(parseUsd("1.1234567")).toBeNull();
    expect(parseUsd("")).toBeNull();
  });
});

describe("pct and countdown", () => {
  it("shows basis points as percent", () => {
    expect(pct(6742n)).toBe("67.4%");
  });

  it("counts down", () => {
    expect(countdown(1000 + 3 * 86400 + 4 * 3600, 1000)).toBe("3d 4h");
    expect(countdown(1000 + 600, 1000)).toBe("10m");
  });
});

describe("toDatetimeLocal", () => {
  it("round-trips through the browser's own parsing of a datetime-local value", () => {
    const t = 1_796_502_551;
    expect(Math.floor(new Date(toDatetimeLocal(t)).getTime() / 1000)).toBe(t);
    expect(toDatetimeLocal(t)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  });
});
