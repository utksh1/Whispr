function createRateLimiter({ limit, windowMs, keyFn, maxKeys = 10000, maxKeyLength = 256 }) {
  const hits = new Map();

  function getRetryAfter(now) {
    let earliestExpiry = Infinity;

    for (const entry of hits.values()) {
      earliestExpiry = Math.min(earliestExpiry, entry.start + windowMs);
    }

    if (!Number.isFinite(earliestExpiry)) {
      return Math.max(1, Math.ceil(windowMs / 1000));
    }

    return Math.max(1, Math.ceil((earliestExpiry - now) / 1000));
  }

  function removeExpired(now) {
    for (const [storedKey, entry] of hits) {
      if (now - entry.start >= windowMs) {
        hits.delete(storedKey);
      }
    }
  }

  function consume(key, now = Date.now()) {
    if (typeof key !== "string" || key.length === 0 || key.length > maxKeyLength) {
      return {
        allowed: false,
        remaining: 0,
        retryAfter: Math.max(1, Math.ceil(windowMs / 1000)),
        reason: "invalid_key",
      };
    }

    const current = hits.get(key);

    if (current && now - current.start < windowMs) {
      if (current.count >= limit) {
        return {
          allowed: false,
          remaining: 0,
          retryAfter: Math.max(1, Math.ceil((windowMs - (now - current.start)) / 1000)),
          reason: "rate_limit",
        };
      }

      current.count += 1;
      return { allowed: true, remaining: Math.max(0, limit - current.count) };
    }

    if (current) {
      hits.delete(key);
    }

    removeExpired(now);

    if (hits.size >= maxKeys) {
      return {
        allowed: false,
        remaining: 0,
        retryAfter: getRetryAfter(now),
        reason: "capacity",
      };
    }

    hits.set(key, { start: now, count: 1 });
    return { allowed: true, remaining: Math.max(0, limit - 1) };
  }

  function middleware(req, res, next) {
    const result = consume(keyFn(req));
    res.setHeader("RateLimit-Limit", String(limit));
    res.setHeader("RateLimit-Remaining", String(result.remaining));

    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfter));
      res.status(429).json({ error: "rate_limit_exceeded" });
      return;
    }

    next();
  }

  return {
    consume,
    middleware,
    get size() {
      return hits.size;
    },
  };
}

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

module.exports = {
  createRateLimiter,
  getClientIp,
};
