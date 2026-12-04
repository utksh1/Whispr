const { authenticateRequest } = require("./middleware/authenticate");
const { createRateLimiter } = require("./middleware/rate-limit");
const { resolveClientIp } = require("./middleware/client-ip");
const { registerAuthMeRoute, registerAuthRoutes } = require("./routes/auth");
const { registerUserRoutes } = require("./routes/users");
const { registerMessageRoutes } = require("./routes/messages");

function registerRoutes(app, { config, repositories, io, trustProxy }) {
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
    keyFn: (req) => resolveClientIp(req, trustProxy),
  });
  app.use("/auth/register", authLimit.middleware);
  app.use("/auth/login", authLimit.middleware);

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
