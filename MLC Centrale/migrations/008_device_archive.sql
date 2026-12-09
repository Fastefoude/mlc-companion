-- Archivage des appareils.
--
-- `archived_at` non nul = appareil archivé : il reste en base (historique
-- intact) mais sort de la liste administrative et ne peut plus recevoir
-- d'invitation. La suppression définitive reste possible, mais uniquement
-- pour un appareil sans opération (operations.device_id n'est pas en cascade).

ALTER TABLE devices
  ADD COLUMN archived_at TIMESTAMPTZ;

CREATE INDEX devices_active_created_at_idx
  ON devices (created_at DESC, id DESC)
  WHERE archived_at IS NULL;

CREATE INDEX devices_archived_at_idx
  ON devices (archived_at)
  WHERE archived_at IS NOT NULL;
