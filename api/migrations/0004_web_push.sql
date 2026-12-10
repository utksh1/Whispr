-- Content-free Web Push wake-ups (Docs/SYSTEM_DESIGN.md §8.1).
-- One push subscription per device. The server stores only the push service URL: pushes
-- carry no payload, so the browser's p256dh/auth payload-encryption keys are never needed.
CREATE TABLE whispr_app.push_subscriptions (
  device_id uuid PRIMARY KEY REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK (endpoint LIKE 'https://%' AND octet_length(endpoint) <= 1024),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- When a pending delivery becomes due for a push. Set at enqueue (peer devices only) and
-- cleared by ACK, expiry or the dispatcher, so a device that is online never gets pushed.
ALTER TABLE whispr_app.deliveries ADD COLUMN push_at timestamptz;
CREATE INDEX deliveries_push_due ON whispr_app.deliveries (push_at) WHERE push_at IS NOT NULL;

GRANT SELECT, INSERT, DELETE ON whispr_app.push_subscriptions TO whispr_runtime;
GRANT UPDATE (endpoint, updated_at) ON whispr_app.push_subscriptions TO whispr_runtime;
GRANT UPDATE (push_at) ON whispr_app.deliveries TO whispr_runtime;
