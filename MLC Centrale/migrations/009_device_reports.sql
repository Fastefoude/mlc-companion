-- Historique immuable des rapports de télémétrie mTLS par appareil.
-- Le contenu reste JSONB pour conserver le contrat validé ; l'audit ne conserve
-- que des métadonnées expurgées dans audit_log.

CREATE TABLE device_reports (
  id UUID PRIMARY KEY,
  device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  collected_at TIMESTAMPTZ NOT NULL,
  report JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX device_reports_device_collected_at_idx
  ON device_reports (device_id, collected_at DESC);
