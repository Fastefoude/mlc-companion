"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const UI_PATH = path.join(__dirname, "..", "public", "index.html");

test("Module Manager conserve le préfixe /modules pour toutes ses API", () => {
  const source = fs.readFileSync(UI_PATH, "utf8");

  assert.match(source, /const API_BASE = location\.pathname\.startsWith\("\/modules\/"\) \? "\/modules" : "";/);
  assert.match(source, /fetch\(`\$\{API_BASE\}\/api\/modules`/);
  assert.match(source, /fetch\(`\$\{API_BASE\}\/api\/modules\/import`/);
  assert.match(source, /fetch\(`\$\{API_BASE\}\/api\/modules\/\$\{encodeURIComponent\(moduleId\)\}\/export`\)/);
  assert.match(source, /fetch\(`\$\{API_BASE\}\/api\/modules\/\$\{encodeURIComponent\(moduleId\)\}`/);
});
