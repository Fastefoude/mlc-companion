"use strict";

const fs = require("node:fs");

const BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id";
const BOOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function unavailable() {
  const error = new Error("Identifiant de démarrage indisponible");
  error.code = "REBOOT_BOOT_ID_UNAVAILABLE";
  return error;
}

// Valide une baseline bootId indépendamment de sa provenance : chaîne
// non vide au format UUID de démarrage du noyau.
function isBootId(value) {
  return typeof value === "string" && BOOT_ID.test(value.trim());
}

// Preuve bootId locale : lue dans le noyau Linux, jamais déduite d'une
// horloge ou d'une télémétrie. Le chemin et la lecture sont injectables pour
// les tests sur doubles.
function createBootIdentity({ readText = (target) => fs.readFileSync(target, "utf8") } = {}) {
  if (typeof readText !== "function") throw unavailable();
  return Object.freeze({
    read() {
      try {
        const value = String(readText(BOOT_ID_PATH)).trim();
        if (!BOOT_ID.test(value)) throw unavailable();
        return value.toLowerCase();
      } catch (error) {
        if (error && error.code === "REBOOT_BOOT_ID_UNAVAILABLE") throw error;
        throw unavailable();
      }
    },
  });
}

module.exports = { BOOT_ID_PATH, createBootIdentity, isBootId };
