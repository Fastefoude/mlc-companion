"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const HTML_PATH = path.join(__dirname, "../public/index.html");
const JS_PATH = path.join(__dirname, "../public/server-log.js");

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

test("Tool Variables accepte les expressions Companion génériques $(connexion:variable)", () => {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const javascript = fs.readFileSync(JS_PATH, "utf8");

  assert.match(html, /\$\(connexion:variable\)/);
  assert.match(javascript, /connectionLabel = match\[1\]\.trim\(\)/);
  assert.match(javascript, /variableId = match\[2\]\.trim\(\)/);
});
