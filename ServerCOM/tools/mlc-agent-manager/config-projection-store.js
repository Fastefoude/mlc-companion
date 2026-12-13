"use strict";

const crypto = require("node:crypto");
const {
  lstatSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  chownSync,
  renameSync,
  rmSync,
} = require("node:fs");

function unavailable() {
  const error = new Error("MLC_AGENT_CONFIG_UNAVAILABLE");
  error.code = "MLC_AGENT_CONFIG_UNAVAILABLE";
  return error;
}

function conflict(currentRevision) {
  const error = new Error("MLC_AGENT_CONFIG_CONFLICT");
  error.code = "MLC_AGENT_CONFIG_CONFLICT";
  error.currentRevision = currentRevision;
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactlyKeys(value, keys) {
  if (!isPlainObject(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function normalizeCentralUrl(value) {
  if (typeof value !== "string" || value.length === 0) throw unavailable();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw unavailable();
  }
  if (url.protocol !== "https:"
    || url.hostname.length === 0
    || url.username !== ""
    || url.password !== ""
    || url.pathname !== "/"
    || url.search !== ""
    || url.hash !== "") {
    throw unavailable();
  }
  return url.origin;
}

function readConfiguration(content) {
  let value;
  try {
    value = JSON.parse(String(content));
  } catch {
    throw unavailable();
  }
  const keys = isPlainObject(value) ? Object.keys(value) : [];
  // `device` reste facultatif : `publicId` est une donnée système attribuée par
  // l'enrôlement côté agent, elle ne conditionne ni la lecture ni le démarrage.
  // `rebootEnabled` est facultatif lui aussi : la clé est installée par
  // install-mlc-agent.sh (lot 2) et appartient à la frontière reboot de
  // l'agent. Le manager la lit sans la publier ni la réécrire.
  // `realtimeVariablesIntervalMs` reste facultatif et non secret : la clé
  // règle la cadence du pull local et doit survivre aux mutations du manager.
  if (!isPlainObject(value)
    || keys.some((key) => !["formatVersion", "enabled", "central", "device", "rebootEnabled", "realtimeVariablesIntervalMs"].includes(key))
    || !["formatVersion", "enabled", "central"].every((key) => keys.includes(key))
    || value.formatVersion !== 1
    || typeof value.enabled !== "boolean"
    || (keys.includes("rebootEnabled") && typeof value.rebootEnabled !== "boolean")
    || (keys.includes("realtimeVariablesIntervalMs")
      && (!Number.isInteger(value.realtimeVariablesIntervalMs)
        || value.realtimeVariablesIntervalMs < 1000
        || value.realtimeVariablesIntervalMs > 300000))
    || !hasExactlyKeys(value.central, ["baseUrl"])
    || (keys.includes("device")
      && (!hasExactlyKeys(value.device, ["publicId"])
        || typeof value.device.publicId !== "string"
        || !/^[\x21-\x7e]{1,128}$/.test(value.device.publicId)))) {
    throw unavailable();
  }
  const configuration = {
    formatVersion: 1,
    enabled: value.enabled,
    central: { baseUrl: normalizeCentralUrl(value.central.baseUrl) },
    device: keys.includes("device") ? { publicId: value.device.publicId } : null,
  };
  // La présence est conservée telle quelle : une clé absente ne doit jamais
  // devenir `false` (elle fermerait la frontière reboot de l'agent), et une
  // clé installée doit survivre à une mutation du manager.
  if (keys.includes("rebootEnabled")) configuration.rebootEnabled = value.rebootEnabled;
  if (keys.includes("realtimeVariablesIntervalMs")) configuration.realtimeVariablesIntervalMs = value.realtimeVariablesIntervalMs;
  return configuration;
}

function assertMetadata(metadata, expectedOwner) {
  if (!metadata
    || typeof metadata.isFile !== "function"
    || typeof metadata.isSymbolicLink !== "function"
    || !metadata.isFile()
    || metadata.isSymbolicLink()
    || (metadata.mode & 0o777) !== 0o640
    || metadata.uid !== expectedOwner.uid
    || metadata.gid !== expectedOwner.gid) {
    throw unavailable();
  }
}

function calculateRevision(configuration) {
  return crypto.createHash("sha256").update(JSON.stringify(configuration)).digest("hex");
}

function normalizeMutation(value) {
  const configurationKeys = isPlainObject(value) && isPlainObject(value.configuration)
    ? Object.keys(value.configuration)
    : [];
  if (!hasExactlyKeys(value, ["expectedRevision", "configuration"])
    || !/^[a-f0-9]{64}$/.test(value.expectedRevision)
    || !["enabled", "central"].every((key) => configurationKeys.includes(key))
    || configurationKeys.some((key) => !["enabled", "central", "rebootEnabled"].includes(key))
    || typeof value.configuration.enabled !== "boolean"
    || (configurationKeys.includes("rebootEnabled")
      && typeof value.configuration.rebootEnabled !== "boolean")
    || !hasExactlyKeys(value.configuration.central, ["baseUrl"])) {
    throw unavailable();
  }
  const configuration = {
    enabled: value.configuration.enabled,
    central: { baseUrl: normalizeCentralUrl(value.configuration.central.baseUrl) },
  };
  // `rebootEnabled` n'est transporté que si l'appelant le fournit explicitement :
  // absent, la valeur installée est préservée au lieu d'être réinitialisée.
  if (configurationKeys.includes("rebootEnabled")) {
    configuration.rebootEnabled = value.configuration.rebootEnabled;
  }
  return {
    expectedRevision: value.expectedRevision,
    configuration,
  };
}

function createProjection(configuration) {
  return {
    schemaVersion: 1,
    revision: calculateRevision(configuration),
    configuration: {
      enabled: configuration.enabled,
      central: configuration.central,
      device: configuration.device,
    },
  };
}

function createMlcAgentConfigProjectionStore({
  configPath,
  expectedOwner,
  filesystem = {
    lstatSync,
    readFileSync,
    writeFileSync,
    chmodSync,
    chownSync,
    renameSync,
    rmSync,
  },
} = {}) {
  if (typeof configPath !== "string" || configPath.length === 0
    || !isPlainObject(expectedOwner)
    || !Number.isInteger(expectedOwner.uid)
    || !Number.isInteger(expectedOwner.gid)
    || typeof filesystem?.lstatSync !== "function"
    || typeof filesystem?.readFileSync !== "function") {
    throw new Error("Configuration du store de projection mlc-agent invalide.");
  }

  const readCurrentConfiguration = () => {
    assertMetadata(filesystem.lstatSync(configPath), expectedOwner);
    return readConfiguration(filesystem.readFileSync(configPath, "utf8"));
  };

  return {
    readProjection() {
      try {
        return createProjection(readCurrentConfiguration());
      } catch (error) {
        if (error?.code === "MLC_AGENT_CONFIG_UNAVAILABLE") throw error;
        throw unavailable();
      }
    },

    updateConfiguration(mutation) {
      let stagingPath = null;
      try {
        if (typeof filesystem.writeFileSync !== "function"
          || typeof filesystem.chmodSync !== "function"
          || typeof filesystem.chownSync !== "function"
          || typeof filesystem.renameSync !== "function"
          || typeof filesystem.rmSync !== "function") {
          throw unavailable();
        }
        const normalizedMutation = normalizeMutation(mutation);
        const current = readCurrentConfiguration();
        const currentRevision = calculateRevision(current);
        if (currentRevision !== normalizedMutation.expectedRevision) throw conflict(currentRevision);

        const next = {
          formatVersion: 1,
          enabled: normalizedMutation.configuration.enabled,
          central: normalizedMutation.configuration.central,
        };
        // `device` n'est réécrit que s'il existe déjà : l'identité reste système
        // et n'apparaît jamais comme `null` dans le document publié.
        if (current.device !== null) next.device = current.device;
        // `rebootEnabled` suit la même règle : la valeur installée est
        // préservée sauf mutation explicite, et l'absence de clé n'est jamais
        // convertie en `false` (ce qui fermerait la frontière reboot).
        if (normalizedMutation.configuration.rebootEnabled !== undefined) {
          next.rebootEnabled = normalizedMutation.configuration.rebootEnabled;
        } else if (Object.prototype.hasOwnProperty.call(current, "rebootEnabled")) {
          next.rebootEnabled = current.rebootEnabled;
        }
        stagingPath = `${configPath}.staging-${crypto.randomUUID()}`;
        filesystem.writeFileSync(stagingPath, JSON.stringify(next), {
          encoding: "utf8",
          mode: 0o640,
          flag: "wx",
        });
        // `mode` est soumis à l'umask et le staging créé par root reçoit son
        // groupe primaire. Ces attributs doivent être normalisés et relus
        // avant le rename : un fichier publié ne doit jamais perdre le groupe
        // qui permet au helper de relire la configuration.
        filesystem.chmodSync(stagingPath, 0o640);
        filesystem.chownSync(stagingPath, expectedOwner.uid, expectedOwner.gid);
        assertMetadata(filesystem.lstatSync(stagingPath), expectedOwner);
        readConfiguration(filesystem.readFileSync(stagingPath, "utf8"));
        filesystem.renameSync(stagingPath, configPath);
        stagingPath = null;
        return createProjection(readCurrentConfiguration());
      } catch (error) {
        if (stagingPath !== null) {
          try {
            filesystem.rmSync(stagingPath, { force: true });
          } catch {
            // Le refus expurgé prévaut : aucun détail filesystem ne sort du store.
          }
        }
        if (error?.code === "MLC_AGENT_CONFIG_CONFLICT") throw error;
        throw unavailable();
      }
    },
  };
}

module.exports = { createMlcAgentConfigProjectionStore, normalizeMutation };
