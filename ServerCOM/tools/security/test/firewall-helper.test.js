"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const helper = path.join(__dirname, "..", "privileged", "mlc-firewallctl.py");

function runHelper(action, payload) {
  return spawnSync("python", [helper, action, "--dry-run"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
}

test("mlc-firewallctl prépare une règle SSH sans exécuter de shell", () => {
  const result = runHelper("interface-control", {
    interfaceName: "eth1",
    action: "allow-ssh",
  });
  const body = JSON.parse(result.stdout);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(body, {
    ok: true,
    action: "interface-control",
    dryRun: true,
    command: ["/usr/sbin/ufw", "allow", "in", "on", "eth1", "to", "any", "port", "22"],
  });
});

test("mlc-firewallctl prépare une politique full open sans exécuter UFW", () => {
  const result = runHelper("set-base-policy", { mode: "full-open" });
  const body = JSON.parse(result.stdout);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(body, {
    ok: true,
    action: "set-base-policy",
    dryRun: true,
    commands: [
      ["/usr/sbin/ufw", "default", "allow", "incoming"],
      ["/usr/sbin/ufw", "default", "allow", "outgoing"],
      ["/usr/sbin/ufw", "--force", "enable"],
    ],
  });
});

test("mlc-firewallctl prépare une suppression de règle numérotée compatible UFW", () => {
  const result = runHelper("delete-rule", { ruleId: "7" });
  const body = JSON.parse(result.stdout);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(body, {
    ok: true,
    action: "delete-rule",
    dryRun: true,
    command: ["/usr/sbin/ufw", "--force", "delete", "7"],
  });
});

test("mlc-firewallctl refuse une interface contenant des métacaractères shell", () => {
  const result = runHelper("interface-control", {
    interfaceName: "eth1;id",
    action: "allow-ssh",
  });
  const body = JSON.parse(result.stdout);

  assert.equal(result.status, 1);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, "PAYLOAD_INVALID");
});

test("mlc-firewallctl ne lit pas stdin depuis un terminal pour une action sans payload", () => {
  const probe = `
import importlib.util
import sys
spec = importlib.util.spec_from_file_location("firewall", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
class InteractiveInput:
    def isatty(self):
        return True
    @property
    def buffer(self):
        raise AssertionError("stdin ne doit pas être lu depuis un terminal")
sys.stdin = InteractiveInput()
assert module.read_payload() == {}
`;
  const result = spawnSync("python", ["-c", probe, helper], { encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
});
