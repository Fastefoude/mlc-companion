"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const managerDirectory = path.join(__dirname, "..", "tools", "manager");
const page = () => fs.readFileSync(path.join(managerDirectory, "index.html"), "utf8");
const script = () => fs.readFileSync(path.join(managerDirectory, "manager.js"), "utf8");
const stylesheet = () => fs.readFileSync(path.join(managerDirectory, "manager.css"), "utf8");

test("l accueil identifie ServerCOM avec la version v0.0.4", () => {
  assert.match(page(), /ServerCOM\s*·\s*v0\.0\.4\s*·\s*port 3000/);
});

test("la carte Surface Plus suit le réglage persistant d activation", () => {
  assert.match(page(), /id="openSurfacePlusBtn"[^>]*hidden/);
  assert.match(script(), /openSurfacePlusBtn\.hidden\s*=\s*!enabled/);
  assert.match(script(), /surfacePlusAutostartInput\.checked\s*=\s*!!j\.surfacePlusAutostart/);
});

test("la règle CSS masquant une carte outil prime sur son style de grille", () => {
  assert.match(stylesheet(), /\.tool-card\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;/);
});
