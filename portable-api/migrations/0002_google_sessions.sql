CREATE TABLE whispr_app.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  subject text NOT NULL,
  UNIQUE (issuer, subject)
);

CREATE TABLE whispr_app.auth_flows (
  token_hash text PRIMARY KEY,
  state text NOT NULL,
  nonce text NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX auth_flows_expiry ON whispr_app.auth_flows (expires_at);

CREATE TABLE whispr_app.sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES whispr_app.accounts(id),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_expiry ON whispr_app.sessions (expires_at);

GRANT SELECT, INSERT ON whispr_app.accounts TO whispr_runtime;
GRANT SELECT, INSERT, DELETE ON whispr_app.auth_flows, whispr_app.sessions TO whispr_runtime;
GRANT UPDATE (revoked_at) ON whispr_app.sessions TO whispr_runtime;
