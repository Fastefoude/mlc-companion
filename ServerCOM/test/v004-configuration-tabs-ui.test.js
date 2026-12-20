"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const managerDirectory = path.join(__dirname, "..", "tools", "manager");
const page = () => fs.readFileSync(path.join(managerDirectory, "index.html"), "utf8");
const script = () => fs.readFileSync(path.join(managerDirectory, "manager.js"), "utf8");

test("l accueil expose un unique bouton Configuration qui ouvre un menu à onglets", () => {
  const html = page();
  assert.match(html, /id="openConfigurationBtn"/);
  assert.doesNotMatch(html, /id="openNetConfigBtn"/);
  assert.match(html, /<dialog[^>]+id="configurationDialog"/);
  assert.match(html, /role="tablist"/);
  assert.match(script(), /configurationDialog\.showModal\(\)/);
});

test("les onglets chargent les interfaces configurables réelles et conservent le réglage accueil", () => {
  const html = page();
  for (const [tab, source] of [
    ["network", "/network/network.html"],
    ["logs", "/server-log/"],
    ["display", "/display/"],
    ["agent", "/mlc-agent/"],
  ]) {
    assert.match(html, new RegExp(`id="configurationTab-${tab}"[^>]+role="tab"`));
    assert.match(html, new RegExp(`<iframe[^>]+src="${source.replace(/[/.]/g, "\\$&")}"`));
  }
  assert.match(html, /id="configurationSettingsPanel"/);
  assert.match(script(), /moveHomeSettingsToConfiguration/);
});

test("l onglet Variables héberge Tool Variables et Journaux reste limité aux journaux", () => {
  const html = page();
  const serverLog = fs.readFileSync(path.join(__dirname, "..", "tools", "server-log", "public", "index.html"), "utf8");
  const variables = fs.readFileSync(path.join(__dirname, "..", "tools", "server-log", "public", "variables.html"), "utf8");

  assert.match(html, /id="configurationTab-variables"[^>]+role="tab"/);
  assert.match(html, /<iframe[^>]+src="\/server-log\/variables\.html"/);
  assert.doesNotMatch(serverLog, /Tool Variables|toolVariables/);
  assert.match(variables, /Tool Variables/);
  assert.match(variables, /Quotidien/);
  assert.match(variables, /À chaque changement/);
});

test("l accès Sécurité quitte le menu par le parcours existant sans iframe ni contournement", () => {
  const html = page();
  assert.match(html, /id="configurationSecurityBtn"/);
  assert.doesNotMatch(html, /<iframe[^>]+src="\/security\//);
  assert.match(script(), /window\.location\.assign\("\/security\/"\)/);
});

test("le clavier pilote les onglets et la fermeture rend le focus au bouton Configuration", () => {
  const source = script();
  assert.match(source, /"ArrowRight"/);
  assert.match(source, /"ArrowLeft"/);
  assert.match(source, /event\.key === "Escape"/);
  assert.match(source, /openConfigurationBtn\?\.focus\(\)/);
});
