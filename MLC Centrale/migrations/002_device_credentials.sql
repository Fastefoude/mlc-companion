CREATE TABLE device_credentials (
  device_id UUID PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ NULL
);

CREATE INDEX device_credentials_active_device_idx
  ON device_credentials (device_id)
  WHERE revoked_at IS NULL;
