"use strict";

const { resolveWiredRoles } = require("./network-discovery");
const { parseWifiConfig } = require("./wifi-config");
const { calculateWifiStatus } = require("./wifi-status");

function createStatusProvider({ collectSnapshot }) {
  if (typeof collectSnapshot !== "function") {
    throw new TypeError("collectSnapshot requis");
  }

  return async function provideStatus() {
    const snapshot = await collectSnapshot();
    const wired = resolveWiredRoles(snapshot.wiredInterfaces);
    const parsedWifi = parseWifiConfig(snapshot.wifiFiles);
    const wifiStatus = calculateWifiStatus({
      configured: parsedWifi.configured,
      ownership: {
        ...parsedWifi.ownership,
        ...snapshot.wifiOwnership,
      },
      services: snapshot.wifiServices,
      runtime: snapshot.wifiRuntime,
      apAddress: parsedWifi.config.apAddress,
    });

    return {
      ok: true,
      hostname: snapshot.hostname,
      generatedAt: new Date().toISOString(),
      wired,
      wifiLocal: {
        ifname: "wlan0",
        ...wifiStatus,
        configured: parsedWifi.configured,
        config: parsedWifi.config,
        ownership: {
          ...parsedWifi.ownership,
          ...snapshot.wifiOwnership,
          valid:
            parsedWifi.ownership.unmanagedRulePresent &&
            snapshot.wifiOwnership?.networkManagerManaged === false,
        },
        services: snapshot.wifiServices,
        runtime: snapshot.wifiRuntime,
      },
    };
  };
}

module.exports = { createStatusProvider };
