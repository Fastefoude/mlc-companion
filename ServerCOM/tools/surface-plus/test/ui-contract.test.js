"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const UI_PATH = path.join(__dirname, "../public/surface-plus.js");

test("Surface Plus conserve son API sous le préfixe proxyfié", () => {
  const javascript = fs.readFileSync(UI_PATH, "utf8");

  assert.match(javascript, /const API_BASE = location\.pathname\.startsWith\("\/surface-plus\/"\) \? "\/surface-plus" : "";/);
  assert.match(javascript, /fetch\(`\$\{API_BASE\}\$\{path\}`/);
});
