BEGIN;

ALTER TABLE agent_events DROP CONSTRAINT IF EXISTS agent_events_type_check;
ALTER TABLE agent_events ADD CONSTRAINT agent_events_type_check CHECK (type IN (
  'main_started', 'main_stopped', 'main_failed', 'started', 'stopped',
  'enrollment_succeeded', 'enrollment_failed', 'loop_failed', 'telemetry_failed',
  'reboot_executed', 'realtime_variables'
));

COMMIT;
