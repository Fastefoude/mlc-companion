BEGIN;

CREATE TABLE device_config_fingerprints (
  device_id UUID PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  projection_sha256 CHAR(64) NOT NULL CHECK (projection_sha256 ~ '^[a-f0-9]{64}$'),
  pulled_at TIMESTAMPTZ NOT NULL,
  divergence_count INTEGER NOT NULL DEFAULT 0 CHECK (divergence_count >= 0)
);

COMMIT;
