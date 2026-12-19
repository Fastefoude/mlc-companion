"use strict";

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function validInstant(value) {
  return typeof value === "string" && ISO_UTC.test(value)
    && !Number.isNaN(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;
}

function invalid() {
  const error = new Error("TOOL_VARIABLES_MONITOR_INVALID");
  error.code = "TOOL_VARIABLES_MONITOR_INVALID";
  return error;
}

function buildToolVariablesMonitor({ declarations, report, readAt, now, cadenceSeconds } = {}) {
  if (!Array.isArray(declarations) || declarations.length > 64 || !report || typeof report !== "object"
    || !report.variables || typeof report.variables !== "object" || Array.isArray(report.variables)
    || !Array.isArray(report.errors) || !validInstant(readAt) || !validInstant(now)
    || !Number.isInteger(cadenceSeconds) || cadenceSeconds < 1) throw invalid();
  const errors = new Map();
  for (const error of report.errors) {
    if (!error || typeof error.key !== "string" || typeof error.code !== "string") throw invalid();
    errors.set(error.key, error.code);
  }
  const stale = Date.parse(now) - Date.parse(readAt) >= cadenceSeconds * 1000;
  return declarations.map((declaration) => {
    if (!declaration || typeof declaration.key !== "string" || !["boolean", "number", "string"].includes(declaration.type)) throw invalid();
    const item = { key: declaration.key };
    if (typeof declaration.label === "string") item.label = declaration.label;
    if (typeof declaration.unit === "string" && declaration.unit.length > 0) item.unit = declaration.unit;
    item.type = declaration.type;
    item.state = stale ? "pending" : errors.has(declaration.key) ? "error" : Object.hasOwn(report.variables, declaration.key) ? "available" : "pending";
    item.readAt = readAt;
    if (item.state === "available") item.value = report.variables[declaration.key];
    if (item.state === "error") item.error = errors.get(declaration.key);
    return item;
  });
}

module.exports = { buildToolVariablesMonitor };
