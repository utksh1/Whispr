const test = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig } = require("../src/config");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildPostgresPoolConfig, buildPostgresSslConfig } = require("../src/repositories/postgres-repositories");
const { validate, registerSchema } = require("../src/validation");
const { HttpError } = require("../src/errors");
const { errorHandler } = require("../src/error-handler");
const { authenticateRequest, authenticateSocket } = require("../src/middleware/authenticate");
const { signToken } = require("../src/services/tokens");

function withEnv(overrides, fn) {
  const snapshot = {
    PORT: process.env.PORT,
    CLIENT_ORIGIN: process.env.CLIENT_ORIGIN,
    JWT_SECRET: process.env.JWT_SECRET,
    TOKEN_TTL_SECONDS: process.env.TOKEN_TTL_SECONDS,
    ENABLE_DEMO_TOOLS: process.env.ENABLE_DEMO_TOOLS,
    STORAGE_DRIVER: process.env.STORAGE_DRIVER,
    STORAGE_PATH: process.env.STORAGE_PATH,
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_CA_CERT: process.env.DATABASE_CA_CERT,
    DISABLE_REALTIME: process.env.DISABLE_REALTIME,
    NODE_ENV: process.env.NODE_ENV,
  };

  Object.assign(process.env, overrides);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(snapshot)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    });
}

test("loadConfig rejects a missing JWT secret", async () => {
  await withEnv({ JWT_SECRET: "" }, () => {
    assert.throws(() => loadConfig(), /JWT_SECRET must be explicitly configured/);
  });
});

test("loadConfig rejects the development JWT secret", async () => {
  await withEnv({ JWT_SECRET: "whispr-dev-secret-change-me" }, () => {
    assert.throws(() => loadConfig(), /JWT_SECRET must be explicitly configured/);
  });
});

test("loadConfig applies defaults and normalizes values", async () => {
  await withEnv(
    {
      PORT: " 5050 ",
      CLIENT_ORIGIN: "https://a.com, https://b.com",
      JWT_SECRET: "  test-only-whispr-jwt-secret-0123456789  ",
      TOKEN_TTL_SECONDS: " 3600 ",
      ENABLE_DEMO_TOOLS: "true",
      NODE_ENV: "development",
      STORAGE_DRIVER: " filesystem ",
      STORAGE_PATH: " data/my-db.json ",
      DATABASE_URL: " postgres://localhost/db ",
      DATABASE_CA_CERT: " /etc/ssl/postgres-ca.pem ",
      DISABLE_REALTIME: "true",
    },
    () => {
      const config = loadConfig();
      assert.equal(config.port, 5050);
      assert.equal(config.jwtSecret, "test-only-whispr-jwt-secret-0123456789");
      assert.equal(config.tokenTtlSeconds, 3600);
      assert.equal(config.enableDemoTools, true);
      assert.equal(config.storageDriver, "filesystem");
      assert.equal(config.storagePath, "data/my-db.json");
      assert.equal(config.databaseUrl, "postgres://localhost/db");
      assert.equal(config.databaseCaCert, "/etc/ssl/postgres-ca.pem");
      assert.equal(config.disableRealtime, true);
      assert.ok(config.allowedOrigins.includes("https://a.com"));
      assert.ok(config.allowedOrigins.includes("https://b.com"));
      assert.ok(config.allowedOrigins.includes("http://localhost:5050"));
      assert.ok(config.allowedOrigins.includes("http://127.0.0.1:5050"));
    }
  );
});

test("PostgreSQL TLS verifies certificates by default", () => {
  assert.deepEqual(buildPostgresSslConfig({}), {
    rejectUnauthorized: true,
  });
});

test("PostgreSQL TLS accepts a configured CA bundle", () => {
  const caPath = path.join(os.tmpdir(), `whispr-postgres-ca-${process.pid}.pem`);
  const ca = "-----BEGIN CERTIFICATE-----\nexample-ca\n-----END CERTIFICATE-----";
  fs.writeFileSync(caPath, ca);

  try {
    assert.deepEqual(buildPostgresSslConfig({ databaseCaCert: caPath }), {
      rejectUnauthorized: true,
      ca,
    });
  } finally {
    fs.rmSync(caPath, { force: true });
  }
});

test("PostgreSQL TLS rejects an unreadable CA bundle path", () => {
  assert.throws(
    () => buildPostgresSslConfig({ databaseCaCert: "/missing/whispr-ca.pem" })
  );
});

test("production config rejects demo mutation tools", async () => {
  await withEnv(
    {
      NODE_ENV: "production",
      ENABLE_DEMO_TOOLS: "true",
      JWT_SECRET: "test-only-whispr-jwt-secret-0123456789",
    },
    () => {
      assert.throws(
        () => loadConfig(),
        /ENABLE_DEMO_TOOLS cannot be enabled in production/
      );
    }
  );
});

test("non-development modes do not enable demo mutation tools", async () => {
  for (const NODE_ENV of ["test", "staging"]) {
    await withEnv({ NODE_ENV, ENABLE_DEMO_TOOLS: "true", JWT_SECRET: "test-only-whispr-jwt-secret-0123456789" }, () => {
      assert.equal(loadConfig().enableDemoTools, false);
    });
  }
});

test("legacy Express server cannot start in production even with demo tools disabled", async () => {
  await withEnv(
    {
      NODE_ENV: "production",
      ENABLE_DEMO_TOOLS: "false",
      JWT_SECRET: "test-only-whispr-jwt-secret-0123456789",
    },
    () => {
      assert.throws(
        () => loadConfig(),
        /legacy Express demo server cannot run in production/
      );
    }
  );
});

test("validate returns parsed data and throws invalid_request", () => {
  const valid = validate(registerSchema, { username: " Alice ", password: "strongpass123" });
  assert.equal(valid.username, "Alice");

  assert.throws(
    () => validate(registerSchema, { username: "a", password: "123" }),
    (error) => error instanceof HttpError && error.statusCode === 400 && error.code === "invalid_request"
  );
});

test("errorHandler formats known errors and fallback internal errors", () => {
  const responses = [];
  const res = {
    headersSent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      responses.push({ statusCode: this.statusCode, payload });
    },
  };

  errorHandler(new HttpError(401, "missing_token"), {}, res, () => {});
  assert.deepEqual(responses[0], {
    statusCode: 401,
    payload: { error: "missing_token" },
  });

  const issueDetails = JSON.stringify([{ path: ["username"], message: "too_short" }]);
  errorHandler(new HttpError(400, "invalid_request", issueDetails), {}, res, () => {});
  assert.deepEqual(responses[1], {
    statusCode: 400,
    payload: { error: "invalid_request", details: [{ path: ["username"], message: "too_short" }] },
  });
});

test("authenticateRequest attaches auth payload on valid token", () => {
  const config = { jwtSecret: "secret", tokenTtlSeconds: 600 };
  const token = signToken({ userId: "u-1" }, config);
  const req = { headers: { authorization: `Bearer ${token}` } };
  let nextError = undefined;
  const middleware = authenticateRequest(config);

  middleware(req, {}, (error) => {
    nextError = error;
  });

  assert.equal(nextError, undefined);
  assert.equal(req.auth.userId, "u-1");
});

test("authenticateSocket reads token from auth and handles missing token", () => {
  const config = { jwtSecret: "secret", tokenTtlSeconds: 600 };
  const token = signToken({ userId: "sock-1" }, config);
  const middleware = authenticateSocket(config);

  const socket = { handshake: { auth: { token }, headers: {} }, data: {} };
  let validError;
  middleware(socket, (error) => {
    validError = error;
  });
  assert.equal(validError, undefined);
  assert.equal(socket.data.auth.userId, "sock-1");

  const missingSocket = { handshake: { auth: {}, headers: {} }, data: {} };
  let missingError;
  middleware(missingSocket, (error) => {
    missingError = error;
  });
  assert.equal(missingError?.code, "missing_token");
});

test("PostgreSQL provider TLS settings cannot replace verified pool options", () => {
  const options = buildPostgresPoolConfig({
    databaseUrl: "postgresql://whispr:p%40ss@db.example:5433/messages?sslmode=require&application_name=whispr",
  });
  const { Client } = require("pg");
  const client = new Client(options);
  assert.equal(options.connectionString, undefined);
  assert.equal(client.connectionParameters.host, "db.example");
  assert.equal(client.connectionParameters.port, 5433);
  assert.equal(options.password, "p@ss");
  assert.equal(client.connectionParameters.database, "messages");
  assert.equal(client.connectionParameters.ssl.rejectUnauthorized, true);
  assert.equal(options.ssl.checkServerIdentity("ignored", {
    subjectaltname: "DNS:db.example",
  }), undefined);
  assert.equal(options.ssl.checkServerIdentity("ignored", {
    subjectaltname: "DNS:other.example",
  }).code, "ERR_TLS_CERT_ALTNAME_INVALID");
});

test("PostgreSQL configuration rejects TLS overrides and socket URIs", () => {
  const base = "postgresql://whispr:invalid@db.example/messages";
  for (const suffix of ["sslmode=disable", "sslmode=verify-ca", "sslmode=require&sslmode=verify-full",
    "ssl=false", "sslrootcert=wrong.pem", "host=other.example"]) {
    assert.throws(() => buildPostgresPoolConfig({ databaseUrl: base + "?" + suffix }), /DATABASE_URL/);
  }
  assert.throws(() => buildPostgresPoolConfig({
    databaseUrl: "postgresql://whispr:invalid@%2Ftmp/messages",
  }), /TCP URI/);
});

test("loadConfig rejects short and obviously low-diversity signing secrets", async () => {
  for (const invalid of ["short-secret", "a".repeat(64), "change-me-for-production-0123456789"]) {
    await withEnv({ JWT_SECRET: invalid }, () => {
      assert.throws(() => loadConfig(), /JWT_SECRET must be explicitly configured/);
    });
  }
});
