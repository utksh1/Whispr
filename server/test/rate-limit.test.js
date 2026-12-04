const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("../src/create-server");
const { createRateLimiter } = require("../src/middleware/rate-limit");
const { registerRoutes } = require("../src/register-routes");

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

test("live counters are never evicted when the limiter reaches capacity", () => {
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 10000,
    keyFn: (req) => req.user,
    maxKeys: 2,
  });

  assert.equal(limiter.consume("alice", 100).allowed, true);
  assert.equal(limiter.consume("bob", 100).allowed, true);
  assert.equal(limiter.consume("alice", 200).allowed, false);

  const rejectedNewKey = limiter.consume("charlie", 200);
  assert.equal(rejectedNewKey.allowed, false);
  assert.equal(rejectedNewKey.reason, "capacity");
  assert.equal(limiter.size, 2);
  assert.equal(limiter.consume("alice", 300).allowed, false);
  assert.equal(limiter.consume("bob", 300).allowed, false);
});

test("expired counters are reclaimed before rejecting a new key", () => {
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 1000,
    keyFn: (req) => req.user,
    maxKeys: 2,
  });

  assert.equal(limiter.consume("alice", 100).allowed, true);
  assert.equal(limiter.consume("bob", 100).allowed, true);
  assert.equal(limiter.consume("charlie", 1100).allowed, true);
  assert.equal(limiter.size, 1);
});

test("invalid and oversized keys do not consume limiter capacity", () => {
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 1000,
    keyFn: (req) => req.user,
    maxKeys: 2,
    maxKeyLength: 12,
  });

  assert.equal(limiter.consume("", 100).reason, "invalid_key");
  assert.equal(limiter.consume("x".repeat(13), 100).reason, "invalid_key");
  assert.equal(limiter.size, 0);
  assert.equal(limiter.consume("valid-user", 100).allowed, true);
  assert.equal(limiter.size, 1);
});

test("HTTP JSON bodies above the configured limit return 413", async () => {
  const old = {
    jsonBodyLimit: process.env.JSON_BODY_LIMIT,
    storageDriver: process.env.STORAGE_DRIVER,
    jwtSecret: process.env.JWT_SECRET,
  };
  process.env.JSON_BODY_LIMIT = "32b";
  process.env.STORAGE_DRIVER = "memory";
  process.env.JWT_SECRET = "test-only-whispr-secret-0123456789";

  const { server } = await createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "strongpass123" }),
    });
    const body = await response.json();

    assert.equal(response.status, 413);
    assert.deepEqual(body, { error: "payload_too_large" });
  } finally {
    server.close();
    for (const [key, value] of Object.entries({
      JSON_BODY_LIMIT: old.jsonBodyLimit,
      STORAGE_DRIVER: old.storageDriver,
      JWT_SECRET: old.jwtSecret,
    })) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});


test("unauthenticated auth attempts are isolated by source IP, not submitted username", () => {
  const loginMiddlewares = [];
  const app = {
    get() {},
    post() {},
    put() {},
    use(...args) {
      if (args[0] === "/auth/login") {
        loginMiddlewares.push(...args.slice(1));
      }
    },
  };
  const config = {
    authRateLimit: 1,
    authRateWindowMs: 60000,
    userSearchRateLimit: 10,
    userSearchRateWindowMs: 60000,
    messageRateLimit: 10,
    messageRateWindowMs: 60000,
    storageDriver: "memory",
  };

  registerRoutes(app, { config, repositories: {}, io: null });

  assert.equal(loginMiddlewares.length, 1);
  const loginLimit = loginMiddlewares[0];
  const createResponse = () => {
    const result = { status: 200, body: null, headers: {} };
    return {
      result,
      setHeader(name, value) {
        result.headers[name] = value;
      },
      status(value) {
        result.status = value;
        return this;
      },
      json(value) {
        result.body = value;
        return this;
      },
    };
  };
  const attempt = (ip) => {
    const response = createResponse();
    let nextCalled = false;

    loginLimit(
      { socket: { remoteAddress: ip }, headers: {}, body: { username: "test-account" } },
      response,
      () => {
        nextCalled = true;
      }
    );

    return { ...response.result, nextCalled };
  };

  assert.equal(attempt("198.51.100.10").nextCalled, true);
  assert.equal(attempt("203.0.113.20").nextCalled, true);
  assert.equal(attempt("198.51.100.10").status, 429);
});
