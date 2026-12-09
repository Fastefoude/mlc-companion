"use strict";

function normalizeValue(rawValue, type) {
  if (type === "string") return { ok: true, value: rawValue };
  if (type === "boolean") {
    if (rawValue === "true") return { ok: true, value: true };
    if (rawValue === "false") return { ok: true, value: false };
    return { ok: false, code: "type_incompatible" };
  }
  if (type === "number") {
    const value = Number(rawValue);
    if (rawValue.trim() !== "" && Number.isFinite(value)) return { ok: true, value };
    return { ok: false, code: "type_incompatible" };
  }
  return { ok: false, code: "format_invalide" };
}

function createCompanionVariableReader({
  baseUrl = "http://127.0.0.1:8000",
  fetchFn = globalThis.fetch,
} = {}) {
  if (typeof fetchFn !== "function") throw new TypeError("fetchFn requis");

  async function read(declarations = []) {
    const variables = {};
    const errors = [];

    for (const declaration of declarations) {
      const isCustom = declaration?.source === "companion-custom";
      const isModuleVariable = declaration?.source === "companion-variable";
      if ((!isCustom && !isModuleVariable) || typeof declaration?.variableId !== "string"
        || (isModuleVariable && typeof declaration?.connectionLabel !== "string")) {
        errors.push({ key: String(declaration?.key || ""), code: "format_invalide" });
        continue;
      }

      const url = new URL(baseUrl);
      url.pathname = isCustom
        ? `/api/custom-variable/${encodeURIComponent(declaration.variableId)}/value`
        : `/api/variable/${encodeURIComponent(declaration.connectionLabel)}/${encodeURIComponent(declaration.variableId)}/value`;

      let response;
      try {
        response = await fetchFn(url.toString(), { method: "GET" });
      } catch (_error) {
        errors.push({ key: String(declaration.key || ""), code: "variable_introuvable" });
        continue;
      }
      if (!response?.ok) {
        errors.push({ key: String(declaration.key || ""), code: "variable_introuvable" });
        continue;
      }

      const normalized = normalizeValue(await response.text(), declaration.type);
      if (!normalized.ok) {
        errors.push({ key: String(declaration.key || ""), code: normalized.code });
        continue;
      }
      variables[declaration.key] = normalized.value;
    }

    return { variables, errors };
  }

  return { read };
}

module.exports = { createCompanionVariableReader };
