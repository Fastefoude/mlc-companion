"use strict";

const { buildToolVariablesMonitor } = require("./tool-variables-monitor");

const DAY_MS = 24 * 60 * 60 * 1000;

function instant(timestamp) { return new Date(timestamp).toISOString(); }
function typed(value, type) {
  return (type === "boolean" && typeof value === "boolean")
    || (type === "number" && typeof value === "number" && Number.isFinite(value))
    || (type === "string" && typeof value === "string" && value.length <= 1024);
}
function sameTyped(left, right, type) {
  if (!typed(left, type) || !typed(right, type)) return false;
  return type === "number" ? (Object.is(left, right) || (left === 0 && right === 0)) : left === right;
}
function emptyState() { return { formatVersion: 1, variables: {} }; }
function usableState(value) {
  return value && value.formatVersion === 1 && value.variables && typeof value.variables === "object" && !Array.isArray(value.variables)
    ? value : emptyState();
}

function createTelemetryVariablesProvider({ declarationStore, reader, stateStore = null, now = Date.now } = {}) {
  if (!declarationStore || typeof declarationStore.read !== "function" || !reader || typeof reader.read !== "function") {
    throw new Error("declarationStore et reader sont requis");
  }
  if (stateStore !== null && (typeof stateStore.read !== "function" || typeof stateStore.write !== "function")) throw new Error("stateStore invalide");

  let cached = null;
  let pending = null;
  let restored = null;
  const state = () => {
    if (restored === null) {
      try { restored = usableState(stateStore ? stateStore.read() : null); } catch { restored = emptyState(); }
    }
    return restored;
  };
  const persist = () => { if (stateStore) stateStore.write(restored); };

  async function collectV1(declaration, currentTime) {
    const cadenceMs = declaration.configuration.cadenceSeconds * 1000;
    if (cached && cached.revision === declaration.revision && currentTime - cached.collectedAt < cadenceMs) return {
      ...cached.report,
      monitor: buildToolVariablesMonitor({ declarations: declaration.configuration.variables, report: cached.report, readAt: cached.readAt, now: instant(currentTime), cadenceSeconds: declaration.configuration.cadenceSeconds }),
    };
    const report = await reader.read(declaration.configuration.variables);
    const readAt = instant(currentTime);
    cached = { revision: declaration.revision, collectedAt: currentTime, readAt, report };
    return { ...report, monitor: buildToolVariablesMonitor({ declarations: declaration.configuration.variables, report, readAt, now: readAt, cadenceSeconds: declaration.configuration.cadenceSeconds }) };
  }

  async function collectV2(declaration, currentTime, forceDaily) {
    const current = state();
    const variables = declaration.configuration.variables;
    const candidates = variables.filter((item) => item.mode === "on-change" || (item.mode === "daily" && (forceDaily || !current.variables[item.key]?.lastSuccessAt || currentTime - Date.parse(current.variables[item.key].lastSuccessAt) >= DAY_MS)));
    const report = candidates.length ? await reader.read(candidates) : { variables: {}, errors: [] };
    const errors = new Map((report.errors || []).map((item) => [item.key, item.code]));
    const monitor = [];
    for (const item of variables) {
      const prior = current.variables[item.key];
      const attempted = candidates.some((candidate) => candidate.key === item.key);
      const error = errors.get(item.key);
      if (attempted && !error && Object.hasOwn(report.variables, item.key) && typed(report.variables[item.key], item.type)) {
        const value = report.variables[item.key];
        const changed = !prior || !sameTyped(prior.lastValue, value, item.type);
        current.variables[item.key] = { type: item.type, lastValue: value, lastSuccessAt: instant(currentTime), lastPublishedAt: (item.mode === "daily" || changed) ? instant(currentTime) : prior.lastPublishedAt };
        const record = { key: item.key, type: item.type, state: "available", readAt: instant(currentTime), value };
        if (item.label !== undefined) record.label = item.label;
        if (item.unit !== undefined) record.unit = item.unit;
        monitor.push(record);
      } else if (attempted) {
        const record = { key: item.key, type: item.type, state: "error", readAt: instant(currentTime), error: error || "variable_introuvable" };
        if (item.label !== undefined) record.label = item.label;
        if (item.unit !== undefined) record.unit = item.unit;
        monitor.push(record);
      } else if (prior && typed(prior.lastValue, item.type)) {
        const record = { key: item.key, type: item.type, state: "available", readAt: prior.lastSuccessAt, value: prior.lastValue };
        if (item.label !== undefined) record.label = item.label;
        if (item.unit !== undefined) record.unit = item.unit;
        monitor.push(record);
      } else {
        monitor.push({ key: item.key, type: item.type, state: "pending", readAt: instant(currentTime) });
      }
    }
    try { persist(); } catch { return { variables: {}, errors: [{ key: "", code: "state_unavailable" }], monitor: monitor.map(({ value, ...item }) => item.state === "available" ? { ...item, state: "pending" } : item) }; }
    return { variables: Object.fromEntries(monitor.filter((item) => item.state === "available").map((item) => [item.key, item.value])), errors: monitor.filter((item) => item.state === "error").map((item) => ({ key: item.key, code: item.error })), monitor };
  }

  async function collect({ forceDaily = false, collection = null } = {}) {
    const declaration = declarationStore.read();
    const currentTime = now();
    if (pending) return pending;
    pending = Promise.resolve(declaration.configuration.formatVersion === 2
      ? collectV2(declaration, currentTime, forceDaily === true || collection !== null)
      : collectV1(declaration, currentTime)).then((report) => {
      if (!collection) return report;
      const daily = new Set(declaration.configuration.variables.filter((item) => item.mode === "daily").map((item) => item.key));
      const monitor = report.monitor.filter((item) => daily.has(item.key));
      return { ...report, variables: Object.fromEntries(monitor.filter((item) => item.state === "available").map((item) => [item.key, item.value])), errors: monitor.filter((item) => item.state === "error").map((item) => ({ key: item.key, code: item.error })), monitor, collection };
    }).finally(() => { pending = null; });
    return pending;
  }
  return { collect };
}

module.exports = { createTelemetryVariablesProvider, sameTyped };
