"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { resolveWiredRoles } = require("../lib/network-discovery");

test("resolveWiredRoles associe l'Ethernet plateforme au contrôle et l'USB avec route par défaut à l'accès extérieur", () => {
  const result = resolveWiredRoles([
    {
      ifname: "eth0",
      mac: "d8:3a:dd:e1:cb:5a",
      bus: "platform",
      driver: "macb",
      path: "platform-1f00100000.ethernet",
      defaultRoute: false,
    },
    {
      ifname: "eth1",
      mac: "7c:c2:c6:46:86:68",
      bus: "usb",
      driver: "ax88179_178a",
      model: "AX88179",
      path: "platform-xhci-hcd.0-usb-0:1:1.0",
      defaultRoute: true,
    },
  ]);

  assert.equal(result.mappingState, "resolved");
  assert.equal(result.controlLan.ifname, "eth0");
  assert.equal(result.externalAccess.ifname, "eth1");
  assert.equal(result.controlLan.role, "controlLan");
  assert.equal(result.externalAccess.role, "externalAccess");
});

test("resolveWiredRoles ne classe pas une interface sans preuve matérielle comme controlLan", () => {
  const result = resolveWiredRoles([
    { ifname: "end0", driver: null, bus: null, defaultRoute: false },
    { ifname: "enx001122334455", driver: "ax88179_178a", bus: "usb", defaultRoute: true },
  ]);

  assert.equal(result.mappingState, "partial");
  assert.equal(result.controlLan, null);
  assert.equal(result.externalAccess.ifname, "enx001122334455");
});
