"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createFirewallClient } = require("../lib/firewall-client");

test("firewallClient délègue uniquement les actions firewall autorisées", async () => {
  const calls = [];
  const client = createFirewallClient({
    invoke: async (action, payload) => {
      calls.push({ action, payload });
      return { ok: true, action };
    },
  });

  assert.equal((await client.setInterfaceControl("eth1", "allow-ssh")).action, "interface-control");
  assert.equal((await client.addRule({ interfaceName: "wlan0", ip: "10.0.0.42", port: 22, proto: "tcp", action: "allow" })).action, "add-rule");
  assert.equal((await client.deleteRule("3")).action, "delete-rule");
  assert.equal((await client.setBasePolicy()).action, "set-base-policy");
  assert.deepEqual(calls, [
    { action: "interface-control", payload: { interfaceName: "eth1", action: "allow-ssh" } },
    { action: "add-rule", payload: { interfaceName: "wlan0", ip: "10.0.0.42", port: 22, proto: "tcp", action: "allow" } },
    { action: "delete-rule", payload: { ruleId: "3" } },
    { action: "set-base-policy", payload: { mode: "full-open" } },
  ]);
});
