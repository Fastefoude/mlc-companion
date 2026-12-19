"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createToolVariablesMonitorUi } = require("../public/tool-variables-monitor-ui.js");

class Element {
  constructor(tagName = "div") { this.tagName = tagName; this.children = []; this.textContent = ""; this.className = ""; this.hidden = false; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
}

function documentDouble() {
  const elements = new Map([
    ["toolVariablesMonitorStatus", new Element()],
    ["toolVariablesMonitorList", new Element("tbody")],
    ["toolVariablesMonitorEmpty", new Element()],
  ]);
  return {
    getElementById(id) { return elements.get(id) || null; },
    createElement(tagName) { return new Element(tagName); },
    elements,
  };
}

test("le moniteur Tool Variables affiche la valeur, l'état, la dernière lecture et l'erreur sans injecter le texte reçu", async () => {
  const document = documentDouble();
  const calls = [];
  const ui = createToolVariablesMonitorUi({
    document,
    fetch: async (path) => {
      calls.push(path);
      return { ok: true, json: async () => ({ monitor: [
        { key: "videoproj.hours", label: "<img src=x>", type: "number", unit: "h", state: "available", value: 421, readAt: "2030-01-15T12:00:00.000Z" },
        { key: "companion.version", state: "error", error: "variable_introuvable", readAt: "2030-01-15T12:00:00.000Z" },
      ] }) };
    },
  });

  await ui.refresh();

  assert.deepEqual(calls, ["/server-log/api/telemetry/v1/monitor"]);
  const rows = document.elements.get("toolVariablesMonitorList").children;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].children[0].textContent, "<img src=x> (videoproj.hours)");
  assert.equal(rows[0].children[1].textContent, "421 h");
  assert.equal(rows[0].children[2].textContent, "Disponible");
  assert.equal(rows[0].children[3].textContent, "2030-01-15T12:00:00.000Z");
  assert.equal(rows[1].children[1].textContent, "—");
  assert.equal(rows[1].children[2].textContent, "Erreur : variable_introuvable");
  assert.equal(document.elements.get("toolVariablesMonitorStatus").textContent, "2 lecture(s) reçue(s) — aucune donnée sensible affichée");
});

test("le moniteur ne transforme pas une lecture périmée ou une erreur de route en lecture fraîche", async () => {
  const document = documentDouble();
  const ui = createToolVariablesMonitorUi({
    document,
    fetch: async () => ({ ok: true, json: async () => ({ monitor: [{ key: "videoproj.on", state: "pending", readAt: "2030-01-15T12:00:00.000Z" }] }) }),
  });

  await ui.refresh();

  const row = document.elements.get("toolVariablesMonitorList").children[0];
  assert.equal(row.children[1].textContent, "—");
  assert.equal(row.children[2].textContent, "Lecture périmée ou en attente");
  assert.equal(row.children[3].textContent, "2030-01-15T12:00:00.000Z");
});
