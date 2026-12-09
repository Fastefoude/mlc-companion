"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const installer = path.join(__dirname, "..", "privileged", "install-helper.sh");

test("install-helper Firewall installe un helper root et limite sudo à ses cinq actions", () => {
  const source = fs.readFileSync(installer, "utf8");

  assert.match(source, /set -eu/);
  assert.match(source, /mlc-firewallctl\.py/);
  assert.match(source, /install -o root -g root -m 0755/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-firewallctl interface-control/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-firewallctl add-rule/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-firewallctl delete-rule/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-firewallctl status/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-firewallctl rules/);
  assert.match(source, /servercom ALL=\(root\) NOPASSWD: MLC_FIREWALLCTL/);
  assert.match(source, /visudo -cf/);
  assert.match(source, /chmod 0440/);
});
