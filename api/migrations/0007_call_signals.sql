-- Call signalling (Docs/SYSTEM_DESIGN.md §8.4).
-- WebRTC offers, answers and hang-ups, each sealed and signed to one recipient device like a message.
-- The server relays them for at most two minutes and deletes each one when its device fetches it.
CREATE TABLE whispr_app.call_signals (
  recipient_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  sender_device_id uuid NOT NULL REFERENCES whispr_app.devices(id) ON DELETE CASCADE,
  payload text NOT NULL CHECK (octet_length(payload) <= 32768),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recipient_device_id, seq)
);
CREATE INDEX call_signals_age ON whispr_app.call_signals (created_at);
CREATE INDEX call_signals_sender ON whispr_app.call_signals (sender_device_id);

GRANT SELECT, INSERT, DELETE ON whispr_app.call_signals TO whispr_runtime;
