"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createStatusProvider } = require("../lib/status-provider");

test("statusProvider compose les rôles filaires et le statut Wi-Fi", async () => {
  const provider = createStatusProvider({
    collectSnapshot: async () => ({
      hostname: "MLCompanion",
      wiredInterfaces: [
        { ifname: "eth0", bus: "platform", driver: "macb", defaultRoute: false },
        { ifname: "eth1", bus: "usb", driver: "ax88179_178a", defaultRoute: true },
      ],
      wifiFiles: {
        unmanaged: "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
        networkd: "[Match]\nName=wlan0\n[Network]\nAddress=10.0.0.1/24\n",
        hostapd: "interface=wlan0\nssid=MON_WIFI_CACHE\nchannel=7\nwpa_passphrase=secret123\n",
        dnsmasq: "interface=wlan0\ndhcp-range=10.0.0.50,10.0.0.60,255.255.255.0,12h\n",
      },
      wifiOwnership: { networkManagerManaged: false },
      wifiServices: {
        networkd: { active: true, enabled: true, failed: false },
        hostapd: { active: true, enabled: true, failed: false },
        dnsmasq: { active: true, enabled: true, failed: false },
      },
      wifiRuntime: {
        exists: true,
        up: true,
        carrier: true,
        addresses: ["10.0.0.1/24"],
      },
    }),
  });

  const result = await provider();

  assert.equal(result.ok, true);
  assert.equal(result.wired.controlLan.ifname, "eth0");
  assert.equal(result.wired.externalAccess.ifname, "eth1");
  assert.equal(result.wifiLocal.state, "ON");
  assert.equal(JSON.stringify(result).includes("secret123"), false);
});
