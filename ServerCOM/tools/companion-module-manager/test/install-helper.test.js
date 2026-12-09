"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("l’installateur rend la zone exports supprimable par servercom", () => {
  const installer = fs.readFileSync(
    path.join(__dirname, "..", "privileged", "install-helper.sh"),
    "utf8"
  );

  assert.match(
    installer,
    /install -d -o root -g servercom -m 0770 \/var\/lib\/servercom\/companion-module-manager\/exports/
  );
  assert.match(installer, /chmod 0770 \/var\/lib\/servercom\/companion-module-manager\/exports/);
  assert.match(installer, /servercom ALL=\(root\) NOPASSWD: MLC_MODULECTL/);
  assert.match(installer, /\/usr\/local\/sbin\/mlc-modulectl export/);
});
