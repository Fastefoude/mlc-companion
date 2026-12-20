"use strict";

const { readFileSync, writeFileSync, renameSync, rmSync } = require("node:fs");

function unavailable() { const error = new Error("TELEMETRY_VARIABLE_STATE_UNAVAILABLE"); error.code = "TELEMETRY_VARIABLE_STATE_UNAVAILABLE"; return error; }
function valid(value) {
  return value && value.formatVersion === 1 && value.variables && typeof value.variables === "object" && !Array.isArray(value.variables);
}
function createTelemetryVariableStateStore({ statePath, filesystem = { readFileSync, writeFileSync, renameSync, rmSync } } = {}) {
  if (typeof statePath !== "string" || statePath.length === 0 || typeof filesystem?.readFileSync !== "function" || typeof filesystem?.writeFileSync !== "function" || typeof filesystem?.renameSync !== "function") throw unavailable();
  return Object.freeze({
    read() {
      try { const parsed = JSON.parse(String(filesystem.readFileSync(statePath, "utf8"))); return valid(parsed) ? parsed : { formatVersion: 1, variables: {} }; }
      catch (error) { if (error?.code === "ENOENT" || error instanceof SyntaxError) return { formatVersion: 1, variables: {} }; throw unavailable(); }
    },
    write(value) {
      if (!valid(value)) throw unavailable();
      const staging = `${statePath}.staging`;
      try { filesystem.writeFileSync(staging, JSON.stringify(value), { mode: 0o600 }); filesystem.renameSync(staging, statePath); }
      catch { try { filesystem.rmSync?.(staging, { force: true }); } catch {} throw unavailable(); }
    },
  });
}
module.exports = { createTelemetryVariableStateStore };
