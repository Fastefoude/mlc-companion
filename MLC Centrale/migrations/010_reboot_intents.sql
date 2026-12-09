-- Structures dédiées au reboot : migration de code uniquement, jamais exécutée par les tests.
CREATE TABLE reboot_intents (
  intent_id UUID PRIMARY KEY,
  requested_by TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft', 'accepted', 'completed-with-exceptions')),
  target_digest CHAR(64) NOT NULL,
  confirmed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  request_idempotency_key TEXT NOT NULL,
  confirm_idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((confirmed_at IS NULL AND expires_at IS NULL) OR expires_at = confirmed_at + interval '5 minutes')
);
CREATE UNIQUE INDEX reboot_intents_requested_by_idempotency_key_uniq
  ON reboot_intents (requested_by, request_idempotency_key);
CREATE TABLE reboot_intent_targets (
  intent_id UUID NOT NULL REFERENCES reboot_intents(intent_id) ON DELETE RESTRICT,
  device_id UUID NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  operation_id UUID UNIQUE,
  -- Transmis une seule fois par le poll mTLS fermé. La consommation durable
  -- est vérifiée par la frontière root; aucune trace applicative ne l'expose.
  execution_nonce TEXT UNIQUE,
  execution_nonce_reference CHAR(64) UNIQUE,
  device_public_id_at_confirmation TEXT,
  display_name_at_confirmation TEXT,
  state TEXT NOT NULL CHECK (state IN ('draft','queued','claimed','dispatched','confirmed','expired','cancelled','failed-before-dispatch','execution-unknown','unconfirmed')),
  pre_boot_id TEXT,
  observed_boot_id TEXT,
  dispatched_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  failure_code TEXT,
  PRIMARY KEY (intent_id, device_id)
);
CREATE UNIQUE INDEX reboot_intent_targets_one_active_per_device
  ON reboot_intent_targets (device_id)
  WHERE state IN ('queued','claimed','dispatched','unconfirmed');
-- A single durable row serializes claims and makes the global active reboot
-- bound effective even when several authenticated agents poll concurrently.
CREATE TABLE reboot_dispatch_gate (
  singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton)
);
INSERT INTO reboot_dispatch_gate (singleton) VALUES (true);
