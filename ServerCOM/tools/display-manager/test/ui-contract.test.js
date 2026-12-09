"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const UI_PATH = path.join(__dirname, "..", "public", "display-manager.js");

test("Display Manager conserve le préfixe /display pour toutes ses API", () => {
  const source = fs.readFileSync(UI_PATH, "utf8");

  assert.match(source, /const API_BASE = location\.pathname\.startsWith\("\/display\/"\) \? "\/display" : "";/);
  assert.match(source, /fetch\(`\$\{API_BASE\}\/api\/display\/status`/);
  assert.match(source, /postJson\(`\$\{API_BASE\}\/api\/display\/rotation`/);
  assert.match(source, /postJson\(`\$\{API_BASE\}\/api\/display\/sleep`/);
});
