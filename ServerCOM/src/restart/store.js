"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  defaultRestartSchedule,
  validateRestartSchedule,
} = require("./schedule");
const { writeJsonAtomicSync } = require("../lib/atomic-write");

const FORMAT_VERSION = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OCCURRENCE = /^(daily|weekly|monthly):\d{4}-\d{2}-\d{2}:\d{2}:\d{2}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RESULT_STATES = Object.freeze([
  "dispatched",
  "confirmed",
  "failed",
  "missed",
  "expired",
  "unconfirmed",
  "execution-unknown",
]);
const MAX_RESULTS = 50;

function invalid(message) {
  const error = new Error(message);
  error.code = "REBOOT_SCHEDULE_STORE_INVALID";
  return error;
}

function defaultState() {
  return Object.freeze({
    lastCheckedAt: null,
    lastFiredOccurrence: null,
    pending: null,
    results: Object.freeze([]),
  });
}

function isIsoUtc(value) {
  return typeof value === "string" && ISO_UTC.test(value) && Number.isFinite(Date.parse(value));
}

function validatePending(pending) {
  if (pending === null) return null;
  if (!pending || typeof pending !== "object" || Array.isArray(pending)) throw invalid("intention en attente invalide");
  const allowed = ["intentId", "deviceId", "occurrence", "scheduledFor", "expiresAt", "baselineBootId", "state", "dispatchedAt"];
  for (const key of Object.keys(pending)) {
    if (!allowed.includes(key)) throw invalid(`champ d'intention inconnu : ${key}`);
  }
  if (!UUID.test(pending.intentId) || typeof pending.deviceId !== "string" || pending.deviceId.length === 0
    || !OCCURRENCE.test(pending.occurrence) || !isIsoUtc(pending.scheduledFor)
    || !isIsoUtc(pending.expiresAt) || (pending.baselineBootId !== null && typeof pending.baselineBootId !== "string")
    || !["dispatching", "dispatched"].includes(pending.state)
    || (pending.dispatchedAt !== null && !isIsoUtc(pending.dispatchedAt))) {
    throw invalid("intention en attente invalide");
  }
  return Object.freeze({ ...pending });
}

function validateResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw invalid("résultat de planification invalide");
  const allowed = ["deviceId", "occurrence", "scheduledFor", "state", "code", "bootIdBefore", "bootIdAfter", "recordedAt"];
  for (const key of Object.keys(result)) {
    if (!allowed.includes(key)) throw invalid(`champ de résultat inconnu : ${key}`);
  }
  if (typeof result.deviceId !== "string" || result.deviceId.length === 0
    || !OCCURRENCE.test(result.occurrence) || !isIsoUtc(result.scheduledFor)
    || !RESULT_STATES.includes(result.state) || !isIsoUtc(result.recordedAt)
    || (result.code !== undefined && typeof result.code !== "string")
    || (result.bootIdBefore !== undefined && result.bootIdBefore !== null && typeof result.bootIdBefore !== "string")
    || (result.bootIdAfter !== undefined && result.bootIdAfter !== null && typeof result.bootIdAfter !== "string")) {
    throw invalid("résultat de planification invalide");
  }
  return Object.freeze({ ...result });
}

function validateState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw invalid("état de planification invalide");
  const allowed = ["lastCheckedAt", "lastFiredOccurrence", "pending", "results"];
  for (const key of Object.keys(state)) {
    if (!allowed.includes(key)) throw invalid(`champ d'état inconnu : ${key}`);
  }
  if (state.lastCheckedAt !== null && !isIsoUtc(state.lastCheckedAt)) throw invalid("lastCheckedAt invalide");
  if (state.lastFiredOccurrence !== null && !OCCURRENCE.test(state.lastFiredOccurrence)) {
    throw invalid("lastFiredOccurrence invalide");
  }
  if (!Array.isArray(state.results)) throw invalid("results invalide");
  return Object.freeze({
    lastCheckedAt: state.lastCheckedAt,
    lastFiredOccurrence: state.lastFiredOccurrence,
    pending: validatePending(state.pending ?? null),
    results: Object.freeze(state.results.slice(-MAX_RESULTS).map(validateResult)),
  });
}

function createRestartStore({
  filePath,
  fileSystem = fs,
  writeJson = writeJsonAtomicSync,
} = {}) {
  if (typeof filePath !== "string" || filePath.trim() === "") {
    throw new TypeError("filePath de planification requis");
  }
  if (!fileSystem || typeof fileSystem.readFileSync !== "function") {
    throw new TypeError("fileSystem requis");
  }

  function load() {
    let raw;
    try {
      raw = fileSystem.readFileSync(filePath, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return Object.freeze({
          schedule: defaultRestartSchedule(),
          state: defaultState(),
          degraded: false,
        });
      }
      return Object.freeze({
        schedule: defaultRestartSchedule(),
        state: defaultState(),
        degraded: true,
        errorCode: "REBOOT_SCHEDULE_STORE_UNAVAILABLE",
      });
    }

    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
        || parsed.formatVersion !== FORMAT_VERSION) {
        throw invalid("format de planification invalide");
      }
      return Object.freeze({
        schedule: validateRestartSchedule(parsed.schedule),
        state: validateState(parsed.state),
        degraded: false,
      });
    } catch (_error) {
      // fail-closed : un fichier illisible ou corrompu ne doit jamais activer
      // un redémarrage. La planification retombe sur "désactivé".
      return Object.freeze({
        schedule: defaultRestartSchedule(),
        state: defaultState(),
        degraded: true,
        errorCode: "REBOOT_SCHEDULE_STORE_CORRUPT",
      });
    }
  }

  function save({ schedule, state }) {
    const normalizedSchedule = validateRestartSchedule(schedule);
    const normalizedState = validateState(state);
    writeJson(filePath, {
      formatVersion: FORMAT_VERSION,
      schedule: normalizedSchedule,
      state: normalizedState,
    });
    return Object.freeze({ schedule: normalizedSchedule, state: normalizedState });
  }

  return Object.freeze({ filePath: path.resolve(filePath), load, save });
}

module.exports = {
  FORMAT_VERSION,
  MAX_RESULTS,
  defaultState,
  validateState,
  createRestartStore,
};
