BEGIN;

CREATE TABLE agent_events (
  device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  event_id UUID NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('main_started', 'main_stopped', 'main_failed', 'started', 'stopped', 'enrollment_succeeded', 'enrollment_failed', 'loop_failed', 'telemetry_failed', 'reboot_executed')),
  payload JSONB NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_events_device_event_unique UNIQUE (device_id, event_id)
);

CREATE INDEX agent_events_device_occurred_at_idx ON agent_events (device_id, occurred_at DESC);

COMMIT;
