"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const page = fs.readFileSync(path.join(__dirname, "..", "public", "network.html"), "utf8");

test("Network affiche la MAC des deux interfaces filaires et rend son indisponibilité explicite", () => {
  assert.match(page, /<dt>Adresse MAC<\/dt><dd id="controlMac">Indisponible<\/dd>/);
  assert.match(page, /<dt>Adresse MAC<\/dt><dd id="externalMac">Indisponible<\/dd>/);
  assert.match(page, /text\(`\$\{prefix\}Mac`,\s*role\.mac\s*\|\|\s*"Indisponible"\)/);
});
