// In-process token buckets. Limits are per API replica; the reverse proxy should add
// per-IP limits in front (see deploy/caddy/sites/api.caddy). Postgres stays authoritative for state.
export function rateLimiter({ now = () => Date.now(), maxKeys = 100_000 } = {}) {
  const buckets = new Map();
  return {
    /** Consumes one token; returns false when `key` exceeded `perMinute` (bursting to `burst`). */
    take(key, perMinute, burst = perMinute) {
      const at = now();
      const refill = perMinute / 60_000;
      const prior = buckets.get(key) ?? { tokens: burst, at };
      const tokens = Math.min(burst, prior.tokens + (at - prior.at) * refill);
      if (buckets.size >= maxKeys && !buckets.has(key)) {
        for (const [stale, bucket] of buckets) {
          if (at - bucket.at > 120_000) buckets.delete(stale);
        }
        if (buckets.size >= maxKeys) return false;
      }
      const allowed = tokens >= 1;
      buckets.set(key, { tokens: allowed ? tokens - 1 : tokens, at });
      return allowed;
    },
    size: () => buckets.size,
  };
}
