-- Chantier 2 : retrait de la voie reboot-intents (décision d'architecture du
-- 2026-12-09 — la voie multi-étapes intents est abandonnée au profit du push
-- unique Centrale -> ServerCOM, qui n'utilise aucune de ces tables).
--
-- Migration de destruction idempotente : chaque DROP est gardé par IF EXISTS,
-- et l'ordre respecte les contraintes de clé étrangère (enfant avant parent).
-- Les index propres à chaque table tombent avec elle ; on ne droppe
-- explicitement aucun index pour rester rejouable sur une base partiellement
-- nettoyée à la main.

DROP TABLE IF EXISTS reboot_intent_targets;
DROP TABLE IF EXISTS reboot_dispatch_gate;
DROP TABLE IF EXISTS reboot_intents;
