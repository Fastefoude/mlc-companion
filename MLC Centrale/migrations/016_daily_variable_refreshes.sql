BEGIN;

CREATE TABLE daily_variable_refreshes (
  request_id uuid PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  requested_by varchar(160) NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('requested', 'pending', 'succeeded', 'failed')),
  requested_at timestamptz NOT NULL,
  claimed_at timestamptz NULL,
  completed_at timestamptz NULL,
  expires_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX daily_variable_refreshes_one_active_per_device
  ON daily_variable_refreshes(device_id)
  WHERE state IN ('requested', 'pending');
CREATE INDEX daily_variable_refreshes_claim_idx
  ON daily_variable_refreshes(device_id, requested_at)
  WHERE state = 'requested';

COMMIT;
