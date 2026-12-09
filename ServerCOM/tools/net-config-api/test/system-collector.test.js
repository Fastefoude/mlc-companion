"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createSystemCollector } = require("../lib/system-collector");

test("systemCollector normalise les interfaces, services et fichiers du Pi", async () => {
  const outputs = new Map([
    ["ip|-j link show", JSON.stringify([
      { ifname: "end0", flags: ["UP", "LOWER_UP"], operstate: "UP", address: "aa:00" },
      { ifname: "enx7cc2c6468668", flags: ["UP", "LOWER_UP"], operstate: "UP", address: "bb:00" },
      { ifname: "wlan0", flags: ["UP", "LOWER_UP"], operstate: "UP", address: "cc:00" },
    ])],
    ["ip|-j address show", JSON.stringify([
      { ifname: "end0", addr_info: [] },
      { ifname: "enx7cc2c6468668", addr_info: [{ family: "inet", local: "192.168.1.144", prefixlen: 24 }] },
      { ifname: "wlan0", addr_info: [{ family: "inet", local: "10.0.0.1", prefixlen: 24 }] },
    ])],
    ["ip|-j route show", JSON.stringify([{ dst: "default", dev: "enx7cc2c6468668", gateway: "192.168.1.254" }])],
    ["nmcli|-t -f DEVICE,TYPE,STATE,CONNECTION device status", "enx7cc2c6468668:ethernet:connected:netplan-end0\nend0:ethernet:disconnected:\nwlan0:wifi:unmanaged:\n"],
  ]);

  const collector = createSystemCollector({
    hostname: () => "MLCompanion",
    command: async (file, args) => ({ stdout: outputs.get(`${file}|${args.join(" ")}`) || "active\n" }),
    listNetInterfaces: async () => ["end0", "enx7cc2c6468668", "wlan0"],
    readUdev: async (ifname) => ifname === "enx7cc2c6468668"
      ? { ID_BUS: "usb", ID_NET_DRIVER: "ax88179_178a", ID_MODEL: "AX88179" }
      : { ID_NET_DRIVER: "macb", ID_PATH: "platform-1f00100000.ethernet" },
    readHostapdConfig: async () => "interface=wlan0\nssid=MON_WIFI_CACHE\nchannel=7\nwpa_passphrase=CONFIGURED\n",
    readText: async (file) => ({
      unmanaged: "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
      networkd: "[Network]\nAddress=10.0.0.1/24\n",

      dnsmasq: "dhcp-range=10.0.0.50,10.0.0.60,255.255.255.0,12h\n",
    })[file],
  });

  const snapshot = await collector();

  assert.equal(snapshot.hostname, "MLCompanion");
  assert.equal(snapshot.wiredInterfaces[0].driver, "macb");
  assert.equal(snapshot.wiredInterfaces[1].bus, "usb");
  assert.equal(snapshot.wiredInterfaces[1].defaultRoute, true);
  assert.deepEqual(snapshot.wifiRuntime.addresses, ["10.0.0.1/24"]);
  assert.equal(snapshot.wifiOwnership.networkManagerManaged, false);
  assert.equal(snapshot.wifiFiles.hostapd.includes("wpa_passphrase=CONFIGURED"), true);
});
