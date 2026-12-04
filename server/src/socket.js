const { authenticateSocket } = require("./middleware/authenticate");
const { createRateLimiter } = require("./middleware/rate-limit");
const { resolveClientIp } = require("./middleware/client-ip");

function registerSocket(io, { config, trustProxy }) {
  if (config.disableRealtime) {
    return;
  }

  const handshakeLimit = createRateLimiter({
    limit: config.socketHandshakeRateLimit,
    windowMs: config.socketHandshakeRateWindowMs,
    keyFn: (socket) => resolveClientIp(socket.request, trustProxy),
  });

  io.use((socket, next) => {
    const result = handshakeLimit.consume(resolveClientIp(socket.request, trustProxy));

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
