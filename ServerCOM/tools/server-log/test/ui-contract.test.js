"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const HTML_PATH = path.join(__dirname, "../public/index.html");
const JS_PATH = path.join(__dirname, "../public/server-log.js");
const VARIABLES_HTML_PATH = path.join(__dirname, "../public/variables.html");
const VARIABLES_JS_PATH = path.join(__dirname, "../public/tool-variables.js");

test("index.html référence un CSS et un JS externes (pas de script/style inline)", () => {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  assert.match(html, /<link[^>]+href="\.\/server-log\.css"/);
  assert.match(html, /<script[^>]+src="\.\/server-log\.js"/);
  assert.equal(/<style[\s>]/i.test(html), false);
  assert.equal(/<script>([\s\S]*?)<\/script>/i.test(html), false);
});

test("Server Log emploie le préfixe proxyfié pour HTTP et WebSocket", () => {
  const javascript = fs.readFileSync(JS_PATH, "utf8");

  assert.match(javascript, /\/server-log\/ws/);
  assert.match(javascript, /fetch\("\/server-log\/api\/health"\)/);
});

test("index.html contient les IDs UI requis et uniques", () => {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const requiredIds = [
    "wsState",
    "healthUpdatedAt",
    "cardCpu",
    "cardMemory",
    "cardTemperature",
    "cardDisk",
    "cardAvailability",
    "sourceSelect",
    "searchInput",
    "pauseBtn",
    "clearBtn",
    "bottomBtn",
    "lineCount",
    "logBox",
  ];

  for (const id of requiredIds) {
    const matches = html.match(new RegExp(`id="${id}"`, "g")) || [];
    assert.equal(matches.length, 1, `id manquant/dupliqué: ${id}`);
  }
});

test("Tool Variables est isolé de Journaux et accepte les expressions Companion génériques $(connexion:variable)", () => {
  const serverLogHtml = fs.readFileSync(HTML_PATH, "utf8");
  const serverLogJavaScript = fs.readFileSync(JS_PATH, "utf8");
  const variablesHtml = fs.readFileSync(VARIABLES_HTML_PATH, "utf8");
  const variablesJavaScript = fs.readFileSync(VARIABLES_JS_PATH, "utf8");

  assert.doesNotMatch(serverLogHtml, /Tool Variables|toolVariables/);
  assert.doesNotMatch(serverLogJavaScript, /toolVariables|variableForm/);
  assert.match(variablesHtml, /\$\(connexion:variable\)/);
  assert.match(variablesHtml, /Quotidien/);
  assert.match(variablesHtml, /À chaque changement/);
  assert.match(variablesJavaScript, /connectionLabel = match\[1\]\.trim\(\)/);
  assert.match(variablesJavaScript, /variableId = match\[2\]\.trim\(\)/);
  assert.match(variablesJavaScript, /createToolVariablesMonitorUi/);
});
