const test = require("node:test");
const assert = require("node:assert/strict");
const { createRateLimiter } = require("../src/middleware/rate-limit");

test("rate limiter allows requests up to the configured limit", () => {
  const limiter = createRateLimiter({
    limit: 2,
    windowMs: 1000,
    keyFn: (req) => req.user,
  });

  assert.equal(limiter.consume("alice", 100).allowed, true);
  assert.equal(limiter.consume("alice", 200).allowed, true);
  const blocked = limiter.consume("alice", 300);

  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.equal(blocked.retryAfter, 1);
});

test("rate limits are isolated by key and reset after the window", () => {
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 1000,
    keyFn: (req) => req.user,
  });

  assert.equal(limiter.consume("alice", 100).allowed, true);
  assert.equal(limiter.consume("bob", 100).allowed, true);
  assert.equal(limiter.consume("alice", 1100).allowed, true);
});

test("middleware returns a consistent 429 response and retry header", () => {
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 5000,
    keyFn: (req) => req.ip,
  });
  const headers = {};
  let status;
  let body;
  let nextCalled = false;
  const res = {
    setHeader(name, value) {
      headers[name] = value;
    },
    status(value) {
      status = value;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  };
  const req = { ip: "127.0.0.1" };

  limiter.middleware(req, res, () => {
    nextCalled = true;
  });
  limiter.middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(status, 429);
  assert.deepEqual(body, { error: "rate_limit_exceeded" });
  assert.equal(headers["RateLimit-Limit"], "1");
  assert.equal(headers["RateLimit-Remaining"], "0");
  assert.equal(headers["Retry-After"], "5");
});
