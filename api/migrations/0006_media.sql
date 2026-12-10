-- Encrypted media (Docs/SYSTEM_DESIGN.md §8.3).
-- A device encrypts a file with a fresh key, uploads the ciphertext straight to object storage through
-- a presigned URL, and sends the key inside the end-to-end encrypted message. This table tracks each
-- stored object so the API can hand out download URLs, enforce quotas, and delete it after 14 days.
CREATE TABLE whispr_app.media_objects (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES whispr_app.accounts(id) ON DELETE CASCADE,
  uploader_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  -- Ciphertext bytes: at most 25 MiB of plaintext plus the AES-GCM IV and tag.
  size integer NOT NULL CHECK (size BETWEEN 1 AND 26214428),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX media_objects_expiry ON whispr_app.media_objects (expires_at);
CREATE INDEX media_objects_pending ON whispr_app.media_objects (created_at) WHERE completed_at IS NULL;
CREATE INDEX media_objects_account_recent ON whispr_app.media_objects (account_id, created_at);

GRANT SELECT, INSERT, DELETE ON whispr_app.media_objects TO whispr_runtime;
GRANT UPDATE (completed_at, expires_at) ON whispr_app.media_objects TO whispr_runtime;
