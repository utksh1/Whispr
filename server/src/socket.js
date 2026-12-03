const { authenticateSocket } = require("./middleware/authenticate");
const { createRateLimiter } = require("./middleware/rate-limit");

function registerSocket(io, { config }) {
  if (config.disableRealtime) {
    return;
  }

  const handshakeLimit = createRateLimiter({
    limit: config.socketHandshakeRateLimit,
    windowMs: config.socketHandshakeRateWindowMs,
    keyFn: (socket) => socket.handshake.address || "unknown",
  });

  io.use((socket, next) => {
    const result = handshakeLimit.consume(socket.handshake.address || "unknown");

    if (!result.allowed) {
      next(new Error("rate_limit_exceeded"));
      return;
    }

    next();
  });
  io.use(authenticateSocket(config));

  io.on("connection", (socket) => {
    const userId = socket.data.auth.sub;
    socket.join(`user:${userId}`);
  });
}

module.exports = {
  registerSocket,
};
