ALTER TABLE devices
  ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX devices_idempotency_key_idx
  ON devices (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
