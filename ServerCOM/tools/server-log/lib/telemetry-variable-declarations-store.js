"use strict";

const crypto = require("node:crypto");
const { readFileSync, writeFileSync, renameSync, rmSync } = require("node:fs");

const VARIABLE_KEY_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$/;
const DEFAULT_CONFIGURATION = Object.freeze({
  formatVersion: 1,
  cadenceSeconds: 30,
  variables: [{
    key: "companion.version",
    label: "Version Bitfocus Companion",
    source: "companion-variable",
    connectionLabel: "internal",
    variableId: "version",
    type: "string",
  }],
});

function unavailable() {
  const error = new Error("TELEMETRY_VARIABLE_DECLARATIONS_INVALID");
  error.code = "TELEMETRY_VARIABLE_DECLARATIONS_INVALID";
  return error;
}

function conflict(currentRevision) {
  const error = new Error("TELEMETRY_VARIABLE_DECLARATIONS_CONFLICT");
  error.code = "TELEMETRY_VARIABLE_DECLARATIONS_CONFLICT";
  error.currentRevision = currentRevision;
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value, allowedKeys) {
  return isPlainObject(value) && Object.keys(value).every((key) => allowedKeys.includes(key));
}

function normalizeDeclaration(value, { requireMode = false } = {}) {
  const requiredKeys = ["key", "source", "variableId", "type"];
  const allowedKeys = [...requiredKeys, "connectionLabel", "unit", "label", "mode"];
  const isCustom = value?.source === "companion-custom";
  const isModuleVariable = value?.source === "companion-variable";
  if (!hasOnlyKeys(value, allowedKeys) || !requiredKeys.every((key) => Object.hasOwn(value, key))
    || (requireMode && !Object.hasOwn(value, "mode"))
    || (Object.hasOwn(value, "mode") && !["daily", "on-change"].includes(value.mode))
    || typeof value.key !== "string" || !VARIABLE_KEY_PATTERN.test(value.key)
    || (!isCustom && !isModuleVariable)
    || typeof value.variableId !== "string" || !/^[^\x00-\x1f\x7f]{1,256}$/.test(value.variableId)
    || (isCustom && Object.hasOwn(value, "connectionLabel"))
    || (isModuleVariable && (typeof value.connectionLabel !== "string" || !/^[^\x00-\x1f\x7f]{1,256}$/.test(value.connectionLabel)))
    || !["boolean", "number", "string"].includes(value.type)
    || (Object.hasOwn(value, "unit") && (typeof value.unit !== "string" || value.unit.length > 32))
    || (Object.hasOwn(value, "label") && (typeof value.label !== "string" || value.label.length > 128))) {
    throw unavailable();
  }

  const declaration = {
    key: value.key,
    source: value.source,
    variableId: value.variableId,
    type: value.type,
  };
  if (isModuleVariable) declaration.connectionLabel = value.connectionLabel;
  if (Object.hasOwn(value, "unit")) declaration.unit = value.unit;
  if (Object.hasOwn(value, "label")) declaration.label = value.label;
  if (Object.hasOwn(value, "mode")) declaration.mode = value.mode;
  return declaration;
}

function normalizeConfiguration(value) {
  const isV1 = value?.formatVersion === 1;
  const isV2 = value?.formatVersion === 2;
  const allowedKeys = isV1 ? ["formatVersion", "cadenceSeconds", "variables"] : ["formatVersion", "variables"];
  if (!hasOnlyKeys(value, allowedKeys)
    || (!isV1 && !isV2)
    || (isV1 && (!Number.isInteger(value.cadenceSeconds) || value.cadenceSeconds < 1))
    || !Array.isArray(value.variables) || value.variables.length > 64) {
    throw unavailable();
  }

  const variables = value.variables.map((item) => normalizeDeclaration(item, { requireMode: isV2 }));
  if (new Set(variables.map((variable) => variable.key)).size !== variables.length) throw unavailable();

  return isV1
    ? { formatVersion: 1, cadenceSeconds: value.cadenceSeconds, variables }
    : { formatVersion: 2, variables };
}

function calculateRevision(configuration) {
  return crypto.createHash("sha256").update(JSON.stringify(configuration)).digest("hex");
}

function createProjection(configuration) {
  return {
    schemaVersion: 1,
    revision: calculateRevision(configuration),
    configuration,
  };
}

function createTelemetryVariableDeclarationsStore({
  configPath,
  filesystem = { readFileSync, writeFileSync, renameSync, rmSync },
} = {}) {
  if (typeof configPath !== "string" || configPath.length === 0
    || typeof filesystem?.readFileSync !== "function") {
    throw new Error("Configuration du store de déclarations télémétrie invalide.");
  }

  function readCurrent() {
    let content;
    try {
      content = filesystem.readFileSync(configPath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return {
        ...DEFAULT_CONFIGURATION,
        variables: DEFAULT_CONFIGURATION.variables.map((variable) => ({ ...variable })),
      };
      throw unavailable();
    }
    try {
      return normalizeConfiguration(JSON.parse(String(content)));
    } catch (error) {
      if (error?.code === "TELEMETRY_VARIABLE_DECLARATIONS_INVALID") throw error;
      throw unavailable();
    }
  }

  return {
    read() {
      try {
        return createProjection(readCurrent());
      } catch (error) {
        if (error?.code === "TELEMETRY_VARIABLE_DECLARATIONS_INVALID") throw error;
        throw unavailable();
      }
    },

    replace(mutation) {
      let stagingPath = null;
      try {
        if (typeof filesystem.writeFileSync !== "function"
          || typeof filesystem.renameSync !== "function"
          || typeof filesystem.rmSync !== "function"
          || !isPlainObject(mutation)
          || Object.keys(mutation).length !== 2
          || typeof mutation.expectedRevision !== "string"
          || !/^[a-f0-9]{64}$/.test(mutation.expectedRevision)) {
          throw unavailable();
        }
        const next = normalizeConfiguration(mutation.configuration);
        const current = readCurrent();
        const currentRevision = calculateRevision(current);
        if (mutation.expectedRevision !== currentRevision) throw conflict(currentRevision);

        stagingPath = `${configPath}.staging-${crypto.randomUUID()}`;
        filesystem.writeFileSync(stagingPath, `${JSON.stringify(next)}\n`, {
          encoding: "utf8",
          mode: 0o640,
          flag: "wx",
        });
        const checked = normalizeConfiguration(JSON.parse(String(filesystem.readFileSync(stagingPath, "utf8"))));
        filesystem.renameSync(stagingPath, configPath);
        stagingPath = null;
        return createProjection(checked);
      } catch (error) {
        if (stagingPath !== null) {
          try {
            filesystem.rmSync(stagingPath, { force: true });
          } catch {
            // La réponse expurgée prévaut sur les détails du système de fichiers.
          }
        }
        if (error?.code === "TELEMETRY_VARIABLE_DECLARATIONS_CONFLICT") throw error;
        throw unavailable();
      }
    },
  };
}

module.exports = {
  createTelemetryVariableDeclarationsStore,
  normalizeConfiguration,
};
