"use strict";

(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.createToolVariablesMonitorUi = exported.createToolVariablesMonitorUi;
}(typeof globalThis === "undefined" ? this : globalThis, function () {
  function text(value) {
    return value === undefined || value === null || value === "" ? "—" : String(value);
  }

  function stateText(item) {
    if (item.state === "available") return "Disponible";
    if (item.state === "error") return `Erreur : ${text(item.error)}`;
    return "Lecture périmée ou en attente";
  }

  function valueText(item) {
    if (item.state !== "available") return "—";
    return item.unit ? `${text(item.value)} ${item.unit}` : text(item.value);
  }

  function createToolVariablesMonitorUi({ document, fetch } = {}) {
    if (!document || typeof document.getElementById !== "function" || typeof document.createElement !== "function" || typeof fetch !== "function") {
      throw new Error("TOOL_VARIABLES_MONITOR_UI_INVALID");
    }
    const status = document.getElementById("toolVariablesMonitorStatus");
    const list = document.getElementById("toolVariablesMonitorList");
    const empty = document.getElementById("toolVariablesMonitorEmpty");
    if (!status || !list || !empty) throw new Error("TOOL_VARIABLES_MONITOR_UI_INVALID");

    function render(monitor) {
      list.replaceChildren();
      for (const item of monitor) {
        const row = document.createElement("tr");
        const label = item.label ? `${item.label} (${item.key})` : text(item.key);
        for (const value of [label, valueText(item), stateText(item), text(item.readAt)]) {
          const cell = document.createElement("td");
          cell.textContent = value;
          row.append(cell);
        }
        list.append(row);
      }
      empty.hidden = monitor.length > 0;
      status.textContent = `${monitor.length} lecture(s) reçue(s) — aucune donnée sensible affichée`;
      status.className = "pill is-ok";
    }

    async function refresh() {
      try {
        const response = await fetch("/server-log/api/telemetry/v1/monitor");
        const body = await response.json();
        if (!response.ok || !Array.isArray(body?.monitor)) throw new Error("monitor unavailable");
        render(body.monitor);
      } catch (_error) {
        list.replaceChildren();
        empty.hidden = false;
        status.textContent = "Lectures indisponibles — aucune donnée sensible affichée";
        status.className = "pill is-critical";
      }
    }

    return { refresh };
  }

  return { createToolVariablesMonitorUi };
}));
