-- History transfer between one account's own devices (Docs/SYSTEM_DESIGN.md §8.2).
-- An active device seals a compressed copy of its local history to another of the account's
-- devices, in signed HPKE parts. The server relays ciphertext only, until the target device
-- merges the transfer and deletes it, or for at most 7 days.
CREATE TABLE whispr_app.history_parts (
  target_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  transfer_id uuid NOT NULL,
  part_index integer NOT NULL CHECK (part_index >= 0),
  part_count integer NOT NULL CHECK (part_count BETWEEN 1 AND 256),
  sender_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  payload text NOT NULL CHECK (octet_length(payload) <= 196608),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_device_id, transfer_id, part_index),
  CHECK (part_index < part_count)
);
CREATE INDEX history_parts_age ON whispr_app.history_parts (created_at);
CREATE INDEX history_parts_sender ON whispr_app.history_parts (sender_device_id);

GRANT SELECT, INSERT, DELETE ON whispr_app.history_parts TO whispr_runtime;
