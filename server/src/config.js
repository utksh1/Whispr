require("dotenv").config();

function parseAllowedOrigins(value) {
  const normalizedValue = typeof value === "string" ? value.trim() : value;

  if (!normalizedValue) {
    return ["http://localhost:3000"];
  }

  return normalizedValue
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function parseBoolean(value) {
  return typeof value === "string" ? value.trim() === "true" : value === true;
}

function parsePositiveInteger(value, fallbackValue) {
  const parsed = Number.parseInt(typeof value === "string" ? value.trim() : value || "", 10);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallbackValue;
}

function normalizeString(value, fallbackValue = "") {
  if (typeof value !== "string") {
    return fallbackValue;
  }

  const normalized = value.trim();
  return normalized || fallbackValue;
}

function loadConfig() {
  const jwtSecret = normalizeString(process.env.JWT_SECRET);

  if (Buffer.byteLength(jwtSecret, "utf8") < 32 ||
      new Set(jwtSecret).size < 12 ||
      /^(?:whispr-dev-secret-change-me|change-me-for-production|replace-with-)/i.test(jwtSecret)) {
    throw new Error("JWT_SECRET must be explicitly configured with a secure value");
  }

  const port = parsePositiveInteger(process.env.PORT, 4000);
  const allowedOrigins = parseAllowedOrigins(process.env.CLIENT_ORIGIN);
  const nodeEnv = normalizeString(process.env.NODE_ENV, "development").toLowerCase();
  const demoToolsRequested = parseBoolean(process.env.ENABLE_DEMO_TOOLS);
  const enableDemoTools = nodeEnv === "development" && demoToolsRequested;

  if (nodeEnv === "production" && demoToolsRequested) {
    throw new Error("ENABLE_DEMO_TOOLS cannot be enabled in production");
  }

  if (nodeEnv === "production") {
    throw new Error("The legacy Express demo server cannot run in production");
  }

  // Always allow the server's own origin and 127.0.0.1 for the Swagger UI
  const selfOrigins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  for (const origin of selfOrigins) {
    if (!allowedOrigins.includes(origin)) {
      allowedOrigins.push(origin);
    }
  }

  return {
    port,
    jwtSecret,
    tokenTtlSeconds: parsePositiveInteger(process.env.TOKEN_TTL_SECONDS, 60 * 60 * 24 * 7),
    allowedOrigins,
    nodeEnv,
    enableDemoTools,
    storageDriver: normalizeString(process.env.STORAGE_DRIVER, "filesystem"),
    storagePath: normalizeString(process.env.STORAGE_PATH, "data/db.json"),
    databaseUrl: normalizeString(process.env.DATABASE_URL),
    databaseCaCert: normalizeString(process.env.DATABASE_CA_CERT),
    disableRealtime: parseBoolean(process.env.DISABLE_REALTIME),
    trustedProxyCidrs: normalizeString(process.env.TRUSTED_PROXY_CIDRS),
    authRateLimit: parsePositiveInteger(process.env.AUTH_RATE_LIMIT, 10),
    authRateWindowMs: parsePositiveInteger(process.env.AUTH_RATE_WINDOW_MS, 15 * 60 * 1000),
    userSearchRateLimit: parsePositiveInteger(process.env.USER_SEARCH_RATE_LIMIT, 60),
    userSearchRateWindowMs: parsePositiveInteger(process.env.USER_SEARCH_RATE_WINDOW_MS, 60 * 1000),
    messageRateLimit: parsePositiveInteger(process.env.MESSAGE_RATE_LIMIT, 30),
    messageRateWindowMs: parsePositiveInteger(process.env.MESSAGE_RATE_WINDOW_MS, 60 * 1000),
    socketHandshakeRateLimit: parsePositiveInteger(process.env.SOCKET_HANDSHAKE_RATE_LIMIT, 20),
    socketHandshakeRateWindowMs: parsePositiveInteger(process.env.SOCKET_HANDSHAKE_RATE_WINDOW_MS, 60 * 1000),
    jsonBodyLimit: normalizeString(process.env.JSON_BODY_LIMIT, "64kb"),
    socketMaxHttpBufferSize: parsePositiveInteger(process.env.SOCKET_MAX_HTTP_BUFFER_SIZE, 1024 * 1024),
  };
}

module.exports = {
  loadConfig,
};
