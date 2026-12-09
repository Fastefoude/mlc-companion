CREATE TYPE operation_state AS ENUM (
  'queued',
  'claimed',
  'downloading',
  'verifying',
  'installing',
  'restarting',
  'verifying-result',
  'done',
  'failed',
  'cancelled',
  'expired'
);

CREATE TABLE devices (
  id UUID PRIMARY KEY,
  device_public_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  enrollment_state TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  reported_versions JSONB NOT NULL DEFAULT '{}'::jsonb,
  group_id UUID,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (char_length(device_public_id) BETWEEN 1 AND 128),
  CHECK (char_length(display_name) BETWEEN 1 AND 160)
);

CREATE TABLE artifacts (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL,
  version TEXT NOT NULL,
  sha256 CHAR(64) NOT NULL UNIQUE,
  byte_size BIGINT NOT NULL CHECK (byte_size > 0),
  source_uri_or_provenance TEXT NOT NULL,
  validation_state TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL,
  CHECK (sha256 ~ '^[a-f0-9]{64}$')
);

CREATE TABLE operations (
  id UUID PRIMARY KEY,
  device_id UUID NOT NULL REFERENCES devices(id),
  adapter_kind TEXT NOT NULL,
  action TEXT NOT NULL,
  artifact_id UUID REFERENCES artifacts(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  state operation_state NOT NULL DEFAULT 'queued',
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  requested_by TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  failure_code TEXT,
  CHECK (
    (state = 'claimed' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR state <> 'claimed'
  )
);

CREATE UNIQUE INDEX operations_one_active_per_device
  ON operations (device_id)
  WHERE state IN ('queued', 'claimed', 'downloading', 'verifying', 'installing', 'restarting', 'verifying-result');

CREATE TABLE operation_events (
  id UUID PRIMARY KEY,
  operation_id UUID NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  payload_redacted JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (operation_id, sequence)
);

CREATE TABLE campaigns (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  artifact_id UUID NOT NULL REFERENCES artifacts(id),
  strategy JSONB NOT NULL,
  max_concurrency INTEGER NOT NULL CHECK (max_concurrency > 0),
  canary_size INTEGER NOT NULL CHECK (canary_size > 0),
  stop_threshold INTEGER NOT NULL CHECK (stop_threshold >= 1),
  state TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  CHECK (char_length(name) BETWEEN 1 AND 160)
);

CREATE TABLE campaign_targets (
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES devices(id),
  state TEXT NOT NULL,
  operation_id UUID REFERENCES operations(id),
  wave INTEGER NOT NULL CHECK (wave >= 0),
  failure_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (campaign_id, device_id)
);

CREATE TABLE audit_log (
  id UUID PRIMARY KEY,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  correlation_id UUID,
  result TEXT NOT NULL,
  metadata_redacted JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX operation_events_by_operation_created_at
  ON operation_events (operation_id, created_at);

CREATE INDEX audit_log_by_object_created_at
  ON audit_log (object_type, object_id, created_at);
