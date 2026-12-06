/**
 * Counts requests per key over a sliding window, in this server process's memory. On Vercel each
 * instance counts separately and forgets when it stops, so this slows abuse down rather than
 * guaranteeing a limit; a firewall rule in front of the route would do that.
 */
export function createRateLimiter({ limit, windowMs, maxKeys = 10_000 }: { limit: number; windowMs: number; maxKeys?: number }) {
  const hits = new Map<string, number[]>();
  /** Seconds to wait before trying again, or 0 if the request is allowed (and counted). */
  return function check(key: string, now = Date.now()): number {
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return Math.ceil((recent[0] + windowMs - now) / 1000);
    }
    recent.push(now);
    hits.delete(key); // re-insert, so the map stays ordered by last use
    hits.set(key, recent);
    if (hits.size > maxKeys) hits.delete(hits.keys().next().value!);
    return 0;
  };
}
