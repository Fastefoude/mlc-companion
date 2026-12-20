"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

class Element {
  constructor({ id, tab, panel } = {}) {
    this.id = id;
    this.dataset = tab ? { configurationTab: tab } : panel ? { configurationPanel: panel } : {};
    this.listeners = new Map();
    this.attributes = new Map();
    this.hidden = false;
    this.open = false;
    this.tabIndex = 0;
    this.parent = null;
    this.focused = false;
  }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  dispatch(type, event = {}) { this.listeners.get(type)?.({ preventDefault() {}, ...event }); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  append(child) { child.parent = this; }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatch("close"); }
}

function loadMenu() {
  const tabs = ["network", "logs", "variables", "display", "agent", "settings", "security"].map((tab) => new Element({ tab }));
  const panels = ["network", "logs", "variables", "display", "agent", "settings", "security"].map((panel) => new Element({ panel }));
  const byId = new Map([
    ["openConfigurationBtn", new Element({ id: "openConfigurationBtn" })],
    ["configurationDialog", new Element({ id: "configurationDialog" })],
    ["configurationCloseBtn", new Element({ id: "configurationCloseBtn" })],
    ["configurationSettingsPanel", new Element({ id: "configurationSettingsPanel" })],
    ["configurationSecurityBtn", new Element({ id: "configurationSecurityBtn" })],
    ["homeSettings", new Element({ id: "homeSettings" })],
  ]);
  const dashboard = new Element({ id: "dashboard" });
  dashboard.append(byId.get("homeSettings"));
  const assigned = [];
  const context = {
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelector: (selector) => selector === ".dashboard-grid" ? dashboard : null,
      querySelectorAll: (selector) => selector.includes("tabpanel") ? panels : tabs,
    },
    window: { open() {}, location: { assign: (url) => assigned.push(url) }, confirm: () => false },
    location: { hash: "", pathname: "/" },
    history: { replaceState: (_state, _title, url) => { context.location.hash = url.startsWith("#") ? url : ""; } },
    setInterval() {},
    fetch() { throw new Error("fetch non attendu dans ce test"); },
    WebSocket: class {},
    Map,
    Array,
    String,
    Number,
    Date,
    console,
  };
  const script = fs.readFileSync(path.join(__dirname, "..", "tools", "manager", "manager.js"), "utf8");
  vm.runInNewContext(script, context, { filename: "manager.js" });
  return { tabs, panels, byId, dashboard, assigned };
}

test("le menu à onglets active les vrais panneaux, conserve les réglages et garde Sécurité hors iframe", () => {
  const { tabs, panels, byId, dashboard, assigned } = loadMenu();
  const opener = byId.get("openConfigurationBtn");
  const dialog = byId.get("configurationDialog");
  const settings = byId.get("homeSettings");

  opener.dispatch("click");
  assert.equal(dialog.open, true);
  assert.equal(panels[0].hidden, false);
  assert.equal(panels[1].hidden, true);

  tabs[2].dispatch("click");
  assert.equal(panels[2].hidden, false);
  assert.equal(panels[0].hidden, true);
  assert.equal(tabs[2].attributes.get("aria-selected"), "true");

  tabs[5].dispatch("click");
  assert.equal(panels[5].hidden, false);
  assert.equal(settings.parent, byId.get("configurationSettingsPanel"));

  tabs[1].dispatch("keydown", { key: "ArrowRight" });
  assert.equal(panels[2].hidden, false);
  assert.equal(settings.parent, dashboard);

  tabs[6].dispatch("click");
  byId.get("configurationSecurityBtn").dispatch("click");
  assert.deepEqual(assigned, ["/security/"]);

  dialog.close();
  assert.equal(settings.parent, dashboard);
  assert.equal(opener.focused, true);
});
