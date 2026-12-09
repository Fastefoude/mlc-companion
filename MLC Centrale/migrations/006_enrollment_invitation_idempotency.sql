ALTER TABLE device_enrollment_invitations
  ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX device_enrollment_invitations_idempotency_idx
  ON device_enrollment_invitations (device_id, created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
