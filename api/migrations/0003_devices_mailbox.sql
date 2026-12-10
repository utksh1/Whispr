-- Profiles, device registry, signed prekeys, pairing transfers and the pending-only
-- ciphertext mailbox. See Docs/SYSTEM_DESIGN.md §4 and §6.

CREATE TABLE whispr_app.profiles (
  account_id uuid PRIMARY KEY REFERENCES whispr_app.accounts(id) ON DELETE CASCADE,
  handle text NOT NULL UNIQUE CHECK (handle ~ '^[a-z0-9][a-z0-9_-]{2,31}$'),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 64),
  identity_key text CHECK (identity_key ~ '^[A-Za-z0-9_-]{122}$'),
  identity_version integer NOT NULL DEFAULT 0 CHECK (identity_version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX profiles_handle_prefix ON whispr_app.profiles (handle text_pattern_ops);

CREATE TABLE whispr_app.devices (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES whispr_app.accounts(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 64),
  signing_key text NOT NULL UNIQUE CHECK (signing_key ~ '^[A-Za-z0-9_-]{122}$'),
  certificate text CHECK (certificate ~ '^[A-Za-z0-9_-]{86}$'),
  certified_at bigint,
  prekey_id integer NOT NULL CHECK (prekey_id > 0),
  prekey text NOT NULL CHECK (prekey ~ '^[A-Za-z0-9_-]{87}$'),
  prekey_revision integer NOT NULL CHECK (prekey_revision > 0),
  prekey_expires_at bigint NOT NULL,
  prekey_signature text NOT NULL CHECK (prekey_signature ~ '^[A-Za-z0-9_-]{86}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  revoked_at timestamptz,
  CHECK (status <> 'active' OR (certificate IS NOT NULL AND certified_at IS NOT NULL AND activated_at IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX devices_account_live ON whispr_app.devices (account_id) WHERE status <> 'revoked';
CREATE INDEX devices_pending_age ON whispr_app.devices (created_at) WHERE status = 'pending';

CREATE TABLE whispr_app.device_pairings (
  device_id uuid PRIMARY KEY REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  approver_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  transfer text NOT NULL CHECK (octet_length(transfer) <= 4096),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE whispr_app.sessions
  ADD COLUMN device_id uuid REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  ADD COLUMN challenge text,
  ADD COLUMN challenge_expires_at timestamptz;
CREATE INDEX sessions_device ON whispr_app.sessions (device_id) WHERE revoked_at IS NULL;

-- One row per (message, recipient device): the idempotency key and delivery state.
-- The ciphertext lives in pending_envelopes only while the row is pending.
CREATE TABLE whispr_app.deliveries (
  message_id uuid NOT NULL,
  recipient_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  sender_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  recipient_account_id uuid NOT NULL REFERENCES whispr_app.accounts(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delivered', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  PRIMARY KEY (message_id, recipient_device_id),
  CHECK ((state = 'pending') = (terminal_at IS NULL))
);
CREATE INDEX deliveries_sender ON whispr_app.deliveries (sender_device_id, message_id);
CREATE INDEX deliveries_pending_expiry ON whispr_app.deliveries (expires_at) WHERE state = 'pending';
CREATE INDEX deliveries_terminal_age ON whispr_app.deliveries (terminal_at) WHERE state <> 'pending';

CREATE TABLE whispr_app.pending_envelopes (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  recipient_device_id uuid NOT NULL,
  message_id uuid NOT NULL,
  payload text NOT NULL CHECK (octet_length(payload) <= 65536),
  PRIMARY KEY (recipient_device_id, seq),
  UNIQUE (message_id, recipient_device_id),
  FOREIGN KEY (message_id, recipient_device_id)
    REFERENCES whispr_app.deliveries (message_id, recipient_device_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE (handle, display_name, identity_key, identity_version, updated_at)
  ON whispr_app.profiles TO whispr_runtime;
GRANT SELECT, INSERT, DELETE ON whispr_app.devices TO whispr_runtime;
GRANT UPDATE (status, certificate, certified_at, prekey_id, prekey, prekey_revision, prekey_expires_at,
  prekey_signature, activated_at, revoked_at) ON whispr_app.devices TO whispr_runtime;
GRANT SELECT, INSERT, DELETE ON whispr_app.device_pairings TO whispr_runtime;
GRANT UPDATE (device_id, challenge, challenge_expires_at) ON whispr_app.sessions TO whispr_runtime;
GRANT SELECT, INSERT, DELETE ON whispr_app.deliveries TO whispr_runtime;
GRANT UPDATE (state, terminal_at) ON whispr_app.deliveries TO whispr_runtime;
GRANT SELECT, INSERT, DELETE ON whispr_app.pending_envelopes TO whispr_runtime;
