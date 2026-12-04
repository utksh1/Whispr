const test = require("node:test");
const assert = require("node:assert/strict");
const { compileTrustedProxies, resolveClientIp } = require("../src/middleware/client-ip");

function connection(remoteAddress, forwardedFor) {
  return { socket: { remoteAddress }, headers: { "x-forwarded-for": forwardedFor } };
}

test("separate clients receive independent identities behind a configured proxy", () => {
  const trust = compileTrustedProxies("192.0.2.10, 2001:db8::/64");
  assert.equal(resolveClientIp(connection("192.0.2.10", "198.51.100.11"), trust), "198.51.100.11");
  assert.equal(resolveClientIp(connection("192.0.2.10", "198.51.100.12"), trust), "198.51.100.12");
  assert.equal(resolveClientIp(connection("2001:db8::1", "2001:db8:1::9"), trust), "2001:db8:1::9");
});

test("direct connections and malformed forwarded values use the remote address", () => {
  const trust = compileTrustedProxies("192.0.2.10");
  assert.equal(resolveClientIp(connection("198.51.100.11", "198.51.100.12"), trust), "198.51.100.11");
  assert.equal(resolveClientIp(connection("192.0.2.10", "invalid"), trust), "192.0.2.10");
  assert.equal(resolveClientIp(connection("192.0.2.10", "198.51.100.11")), "192.0.2.10");
});

test("misconfigured blanket proxy trust is rejected", () => {
  for (const entry of ["true", "1", "0.0.0.0/0", "::/0", "192.0.2.10/33"]) {
    assert.throws(() => compileTrustedProxies(entry), /TRUSTED_PROXY_CIDRS/);
  }
});

test("Socket.IO handshake buckets are separate for clients behind a trusted proxy", () => {
  const { registerSocket } = require("../src/socket");
  const handlers = [];
  const io = { use(handler) { handlers.push(handler); }, on() {} };
  registerSocket(io, {
    config: { socketHandshakeRateLimit: 1, socketHandshakeRateWindowMs: 60000 },
    trustProxy: compileTrustedProxies("192.0.2.10"),
  });
  assert.equal(handlers.length, 2);
  function attempt(address) {
    let result;
    handlers[0]({ request: connection("192.0.2.10", address) }, (error) => {
      result = error?.message ?? "allowed";
    });
    return result;
  }
  assert.equal(attempt("198.51.100.11"), "allowed");
  assert.equal(attempt("198.51.100.12"), "allowed");
  assert.equal(attempt("198.51.100.11"), "rate_limit_exceeded");
});
