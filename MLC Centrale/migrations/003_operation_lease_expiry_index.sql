CREATE INDEX operations_active_lease_expiry_idx
  ON operations (lease_expires_at)
  WHERE lease_expires_at IS NOT NULL
    AND state NOT IN ('done', 'failed', 'cancelled', 'expired');
