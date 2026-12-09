-- Canal de reboot distant par appareil.
--
-- Le jeton est créé par ServerCOM à l'installation de l'invitation et remonté
-- à Centrale au moment de l'enrôlement ; Centrale le renvoie ensuite à
-- ServerCOM dans `Authorization: Bearer` lors du push `POST /api/reboot`.
-- Table additive : aucune migration destructive, la voie reboot-intents
-- existante n'est pas modifiée.

CREATE TABLE device_reboot_channels (
  device_id UUID PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  bearer_token CHAR(64) NOT NULL,
  servercom_base_url TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (bearer_token ~ '^[a-f0-9]{64}$'),
  CHECK (servercom_base_url ~ '^http://([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]{1,5}$')
);
