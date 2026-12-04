const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { io: connectClient } = require("socket.io-client");
const { createServer } = require("../src/create-server");
const { signToken } = require("../src/services/tokens");

test("Socket.IO accepts a normal connection and rejects payloads above the configured limit", { timeout: 6000 }, async (t) => {
  const configEnv = {
    STORAGE_DRIVER: "memory",
    JWT_SECRET: "test-only-whispr-secret-0123456789",
    DISABLE_REALTIME: "false",
    SOCKET_MAX_HTTP_BUFFER_SIZE: "512",
  };
  const previous = Object.fromEntries(Object.keys(configEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, configEnv);
  let context;
  try {
    context = await createServer();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const { server, io, config } = context;
  t.after(() => new Promise((resolve) => io.close(resolve)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const token = signToken({ sub: "socket-integration-fixture" }, config);
  function makeClient(auth) {
    const client = connectClient(endpoint, { auth, transports: ["websocket"],
      autoConnect: false, forceNew: true, reconnection: false, timeout: 3000 });
    t.after(() => { client.close(); });
    return client;
  }

  const normal = makeClient({ token });
  const connected = once(normal, "connect");
  normal.connect();
  await connected;
  assert.equal(normal.connected, true);

  const oversized = makeClient({ token });
  const secondConnected = once(oversized, "connect");
  oversized.connect();
  await secondConnected;

  const disconnected = once(oversized, "disconnect");
  oversized.emit("test-payload", "x".repeat(2048));
  const [reason] = await disconnected;
  assert.match(reason, /transport (close|error)/);
  assert.equal(oversized.connected, false);
  assert.equal(normal.connected, true);
});
