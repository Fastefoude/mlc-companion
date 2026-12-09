CREATE TABLE device_enrollment_invitations (
  id UUID PRIMARY KEY,
  device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE UNIQUE INDEX device_enrollment_invitations_one_open_per_device
  ON device_enrollment_invitations (device_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE INDEX device_enrollment_invitations_consumption_idx
  ON device_enrollment_invitations (device_id, token_hash)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE device_certificates (
  id UUID PRIMARY KEY,
  device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  serial_hex TEXT NOT NULL UNIQUE,
  public_key_sha256 CHAR(64) NOT NULL UNIQUE,
  subject_alt_name TEXT NOT NULL,
  not_before TIMESTAMPTZ NOT NULL,
  not_after TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  replaced_by_certificate_id UUID REFERENCES device_certificates(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (serial_hex ~ '^[a-f0-9]{16,128}$'),
  CHECK (public_key_sha256 ~ '^[a-f0-9]{64}$'),
  CHECK (not_after > not_before),
  CHECK (revocation_reason IS NULL OR char_length(revocation_reason) BETWEEN 1 AND 64)
);

CREATE UNIQUE INDEX device_certificates_one_active_per_device
  ON device_certificates (device_id)
  WHERE revoked_at IS NULL;

CREATE INDEX device_certificates_active_serial_idx
  ON device_certificates (serial_hex)
  WHERE revoked_at IS NULL;

ALTER TABLE devices
  ADD CONSTRAINT devices_enrollment_state_check
  CHECK (enrollment_state IN ('pending', 'enrolled', 'revoked'));
