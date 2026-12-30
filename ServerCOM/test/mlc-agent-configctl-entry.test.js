"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "../tools/mlc-agent-manager");
const entry = fs.readFileSync(path.join(root, "privileged/mlc-agent-configctl.js"), "utf8");
const installer = fs.readFileSync(path.join(root, "privileged/install-helper.sh"), "utf8");
const { createMlcAgentConfigPrivilegedHelper } = require(path.join(root, "privileged-helper.js"));
const fixture = "a".repeat(64);

function run(action, input, options = {}) {
  const data = Buffer.from(input); let offset = 0; let output = ""; const reads = [];
  const fakeFs = {
    readSync(fd, buffer, start, length) {
      assert.equal(fd, 0); const n = Math.min(length, data.length - offset);
      data.copy(buffer, start, offset, offset + n); offset += n; return n;
    },
    readFileSync(name) {
      reads.push(name);
      if (options.missing) throw new Error("fixture absent");
      return options.stored ?? fixture;
    },
  };
  const proc = { argv: ["node", "main.js", action], getuid: () => options.uid ?? 0, stdout: { write(s) { output += s; } }, exitCode: 0 };
  const helper = createMlcAgentConfigPrivilegedHelper({ filesystem: fakeFs });
  const requireFake = name => {
    if (name === "node:fs") return fakeFs;
    if (name === "./privileged-helper") return { createMlcAgentConfigPrivilegedHelper: () => helper };
    throw new Error("unexpected dependency");
  };
  vm.runInNewContext(entry, { require: requireFake, process: proc, Buffer });
  return { body: JSON.parse(output), exit: proc.exitCode, reads };
}
const payload = token => JSON.stringify({ token });
test("entrée réelle vers helper réel : jeton factice accepté et différent refusé", () => {
  for (const [token, accepted] of [[fixture, true], ["b".repeat(64), false]]) {
    const r = run("verify-realtime-variables-token", payload(token));
    assert.deepEqual(r.body, { ok: true, accepted }); assert.equal(r.exit, 0);
    assert.deepEqual(r.reads, ["/etc/mlc-agent/realtime-variables-token"]);
  }
});
test("format et payload invalides, action inconnue, identité non root", () => {
  let r = run("verify-realtime-variables-token", payload("bad"));
  assert.deepEqual(r.body, { ok: true, accepted: false }); assert.deepEqual(r.reads, []);
  for (const [action, input, options] of [
    ["verify-realtime-variables-token", "{", {}],
    ["verify-realtime-variables-token", JSON.stringify({ token: fixture, extra: true }), {}],
    ["unknown", payload(fixture), {}],
    ["verify-realtime-variables-token", payload(fixture), { uid: 1000 }],
  ]) {
    r = run(action, input, options); assert.equal(r.exit, 1);
    assert.equal(r.body.error.code, "MLC_AGENT_CONFIG_UNAVAILABLE"); assert.deepEqual(r.reads, []);
  }
});
test("stockage factice absent ou invalide : refus expurgé", () => {
  for (const options of [{ missing: true }, { stored: "invalid" }]) {
    const r = run("verify-realtime-variables-token", payload(fixture), options);
    assert.deepEqual(r.body, { ok: false, error: { code: "MLC_REBOOT_TOKEN_UNAVAILABLE" } });
    assert.equal(r.exit, 0);
  }
});
test("non-régression action reboot et liste sudoers auxiliaire", () => {
  const r = run("verify-reboot-token", payload(fixture));
  assert.deepEqual(r.body, { ok: true, accepted: true });
  assert.deepEqual(r.reads, ["/etc/servercom/reboot-token"]);
  for (const name of ["read-projection", "update-configuration", "install-bootstrap", "verify-reboot-token", "verify-realtime-variables-token"]) {
    const action = new RegExp(`/usr/local/sbin/mlc-agent-configctl ${name}(?:,|\\r?\\n)`);
    assert.match(installer, action);
    assert.match(installer.replace(/\r?\n/g, "\n"), action);
    assert.match(installer.replace(/\r?\n/g, "\r\n"), action);
    assert.doesNotMatch(`/usr/local/sbin/mlc-agent-configctl ${name}-unexpected\r\n`, action);
  }
  assert.match(installer, /install -o root -g root -m 0640 "\$TMP_DIR\/source-address\.js" "\$TARGET_DIR\/source-address\.js"/);
});
