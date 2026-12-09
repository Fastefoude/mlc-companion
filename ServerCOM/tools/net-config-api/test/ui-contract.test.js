"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const UI_PATH = path.join(__dirname, "..", "public", "network.html");

test("Configuration réseau conserve le préfixe /network pour toutes ses API", () => {
  const source = fs.readFileSync(UI_PATH, "utf8");

  assert.match(source, /const API_BASE = location\.pathname\.startsWith\("\/network\/"\) \? "\/network" : "";/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/network\/status"/);
  assert.match(source, /fetch\(`\$\{API_BASE\}\/api\/network\/wired\/config`/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/network\/wifi-local\/config"/);
  assert.match(source, /fetch\(`\$\{API_BASE\}\/api\/network\/wifi-local\/\$\{action\}`/);
});

test("Configuration réseau envoie le DHCP Wi-Fi dans l'objet attendu par l'API", () => {
  const source = fs.readFileSync(UI_PATH, "utf8");

  assert.match(source, /dhcp:\s*\{\s*start:\s*\$\("configDhcpStart"\)\.value,\s*end:\s*\$\("configDhcpEnd"\)\.value,\s*lease:\s*\$\("configLease"\)\.value,?\s*\}/s);
  assert.doesNotMatch(source, /dhcpLease:\s*\$\("configLease"\)\.value/);
});
