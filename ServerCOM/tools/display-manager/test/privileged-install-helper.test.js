"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const installer = path.join(__dirname, "..", "privileged", "install-helper.sh");
const canonicalInstaller = path.join(__dirname, "..", "..", "..", "installateur", "install-servercom.sh");

test("l’installateur Display Manager livre un helper root et limite sudo à trois actions", () => {
  const source = fs.readFileSync(installer, "utf8");

  assert.match(source, /mlc-displayctl\.py/);
  assert.match(source, /install -o root -g root -m 0755/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-displayctl status/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-displayctl set-rotation/);
  assert.match(source, /\/usr\/local\/sbin\/mlc-displayctl set-sleep/);
  assert.match(source, /servercom ALL=\(root\) NOPASSWD: MLC_DISPLAYCTL/);
  assert.match(source, /visudo -cf/);
  assert.doesNotMatch(source, /NOPASSWD:\s*ALL/);
});

test("l’installateur canonique installe aussi le helper Display Manager", () => {
  const source = fs.readFileSync(canonicalInstaller, "utf8");

  assert.match(source, /tools\/display-manager\/privileged\/install-helper\.sh/);
  assert.match(source, /install_helper display tools\/display-manager\/privileged\/install-helper\.sh/);
});
