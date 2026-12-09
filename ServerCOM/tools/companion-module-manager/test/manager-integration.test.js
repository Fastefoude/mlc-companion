"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const managerRoot = path.join(__dirname, "..", "..", "manager");

test("le Manager ouvre Modules Companion sous le préfixe proxyfié /modules/", () => {
  const html = fs.readFileSync(path.join(managerRoot, "index.html"), "utf8");
  const javascript = fs.readFileSync(path.join(managerRoot, "manager.js"), "utf8");

  assert.match(html, /id="openModuleManagerBtn"/);
  assert.match(html, />Modules Companion</);
  assert.match(javascript, /openModuleManagerBtn/);
  assert.match(javascript, /window\.open\("\/modules\//);
  assert.doesNotMatch(javascript, /:3130\//);
});
