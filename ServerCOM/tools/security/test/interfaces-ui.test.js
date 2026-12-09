"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");

test("l'interface Security conserve le préfixe /security pour ses API", () => {
  assert.match(source, /const API_BASE = location\.pathname\.startsWith\("\/security\/"\) \? "\/security" : "";/);
  assert.match(source, /fetch\("\/api\/auth\/login"/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/auth\/change-password"/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/auth\/change-login"/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/firewall\/interfaces"/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/firewall\/status"/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/firewall\/rules"/);
  assert.doesNotMatch(source, /\["controlLan", "wlan0", "externalAccess"\]/);
});

test("l'interface Security expose la vue Firewall, les règles par réseau et les profils", () => {
  assert.match(source, /id="applyFullOpenPolicy"/);
  assert.match(source, /Politique full open/);
  assert.match(source, /fetch\(API_BASE \+ "\/api\/firewall\/base-policy", \{ method: "POST" \}\)/);
  assert.match(source, /confirm\(/);
  assert.match(source, /id="fwStatusTitle"/);
  assert.match(source, /Règles appliquées par réseau/);
  assert.match(source, /removeFwRule/);
  assert.match(source, /servercom: \{ label: "ServerCOM", port: "3000", proto: "tcp"/);
  assert.match(source, /companion: \{ label: "Companion", port: "8000", proto: "tcp"/);
  assert.match(source, /osc: \{ label: "OSC", port: "8000", proto: "udp"/);
  assert.match(source, /\.rule-list \{ display: grid; gap: 7px; max-height: 320px; overflow-y: auto;/);
});
