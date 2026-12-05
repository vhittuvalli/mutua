/** mUSDC has 6 decimals, like real USDC. */
export const DECIMALS = 6;
const UNIT = 10n ** BigInt(DECIMALS);

export function usd(amount: bigint | undefined, digits = 2): string {
  if (amount === undefined) return "…";
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const whole = abs / UNIT;
  const cents = ((abs % UNIT) * 10n ** BigInt(digits)) / UNIT;
  const str = `$${whole.toLocaleString("en-US")}${digits > 0 ? "." + cents.toString().padStart(digits, "0") : ""}`;
  return negative ? `-${str}` : str;
}

/** Parse a dollar amount typed by the user ("1,500.25") into mUSDC units. */
export function parseUsd(input: string): bigint | null {
  const clean = input.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,6})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  return BigInt(whole) * UNIT + BigInt(frac.padEnd(DECIMALS, "0"));
}

/** Basis points (10_000 = 100%) as a percentage. */
export const pct = (bps: bigint | number | undefined, digits = 1) =>
  bps === undefined ? "…" : `${(Number(bps) / 100).toFixed(digits)}%`;

export const shortAddr = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

export function date(ts: bigint | number | undefined): string {
  if (ts === undefined || ts === 0n || ts === 0) return "—";
  return new Date(Number(ts) * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** "3d 4h" / "2h 5m" / "12m" between a unix time and `now` (seconds). */
export function countdown(target: bigint | number, now: number): string {
  let s = Math.abs(Number(target) - now);
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  const m = Math.ceil((s - h * 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** Unix seconds as the value of an <input type="datetime-local"> (local time, to the second). */
export function toDatetimeLocal(ts: number): string {
  const d = new Date(ts * 1000);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 19);
}
