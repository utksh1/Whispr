const { authenticateRequest } = require("./middleware/authenticate");
const { createRateLimiter, getClientIp } = require("./middleware/rate-limit");
const { registerAuthMeRoute, registerAuthRoutes } = require("./routes/auth");
const { registerUserRoutes } = require("./routes/users");
const { registerMessageRoutes } = require("./routes/messages");

function registerRoutes(app, { config, repositories, io }) {
  /**
   * @openapi
   * /:
   *   get:
   *     summary: Service Overview
   *     description: Public metadata entrypoint for the backend plus useful links.
   *     tags: [Meta]
   *     responses:
   *       200:
   *         description: Public service metadata.
   */
  app.get("/", (req, res) => {
    res.json({
      service: "Whispr Backend",
      status: "ok",
      docs: {
        ui: "/docs",
        openapi: "/openapi.json",
        health: "/health",
        register: "POST /auth/register",
        login: "POST /auth/login",
      },
      note: "Protected API routes require Authorization: Bearer <token>.",
    });
  });

  /**
   * @openapi
   * /health:
   *   get:
   *     summary: Health Check
   *     description: Public readiness probe for the Whispr backend.
   *     tags: [Meta]
   *     responses:
   *       200:
   *         description: Service health payload.
   */
  app.get("/health", (req, res) => {
    res.json({
      status: "ok",
      service: "Whispr Backend",
      storageDriver: config.storageDriver,
    });
  });

  const authLimit = createRateLimiter({
    limit: config.authRateLimit,
    windowMs: config.authRateWindowMs,
    keyFn: (req) => getClientIp(req),
  });
  const authAccountLimit = createRateLimiter({
    limit: config.authRateLimit,
    windowMs: config.authRateWindowMs,
    keyFn: (req) =>
      typeof req.body?.username === "string"
        ? req.body.username.trim().toLowerCase()
        : "unknown",
  });
  app.use("/auth/register", authLimit.middleware, authAccountLimit.middleware);
  app.use("/auth/login", authLimit.middleware, authAccountLimit.middleware);

  registerAuthRoutes(app, { config, repositories });

  app.use(authenticateRequest(config));

  const userSearchLimit = createRateLimiter({
    limit: config.userSearchRateLimit,
    windowMs: config.userSearchRateWindowMs,
    keyFn: (req) => req.auth.sub,
  });
  const messageLimit = createRateLimiter({
    limit: config.messageRateLimit,
    windowMs: config.messageRateWindowMs,
    keyFn: (req) => req.auth.sub,
  });

  registerAuthMeRoute(app, { repositories });
  registerUserRoutes(app, { repositories, userSearchLimit });
  registerMessageRoutes(app, { config, repositories, io, messageLimit });
}

module.exports = {
  registerRoutes,
};
