function createRateLimiter({ limit, windowMs, keyFn }) {
  const hits = new Map();
  const maxKeys = 10000;

  function consume(key, now = Date.now()) {
    const current = hits.get(key);

    if (!current || now - current.start >= windowMs) {
      if (hits.size >= maxKeys) {
        for (const [oldKey, oldValue] of hits) {
          if (now - oldValue.start >= windowMs) {
            hits.delete(oldKey);
          }
        }
        if (hits.size >= maxKeys) {
          hits.delete(hits.keys().next().value);
        }
      }
      hits.set(key, { start: now, count: 1 });
      return { allowed: true, remaining: Math.max(0, limit - 1) };
    }

    if (current.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfter: Math.max(1, Math.ceil((windowMs - (now - current.start)) / 1000)),
      };
    }

    current.count += 1;
    return { allowed: true, remaining: Math.max(0, limit - current.count) };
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

  return { consume, middleware };
}

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

module.exports = {
  createRateLimiter,
  getClientIp,
};
