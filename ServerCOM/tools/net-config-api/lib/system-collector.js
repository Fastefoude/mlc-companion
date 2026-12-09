"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { runFile } = require("./command");

const WIFI_FILES = {
  unmanaged: "/etc/NetworkManager/conf.d/10-unmanaged-wlan0.conf",
  networkd: "/etc/systemd/network/40-wifi.network",
  hostapd: "/etc/hostapd/hostapd.conf",
  dnsmasq: "/etc/dnsmasq.conf",
};

function parseProperties(text = "") {
  const properties = {};
  for (const line of String(text).split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0) properties[line.slice(0, index)] = line.slice(index + 1);
  }
  return properties;
}

function parseNmcliDevices(text = "") {
  return new Map(
    String(text)
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [device, type, state, connection] = line.split(":");
        return [device, { device, type, state, connection: connection || null }];
      })
  );
}

async function defaultCommand(file, args) {
  try {
    return await runFile(file, args);
  } catch (error) {
    return {
      stdout: error.stdout || "",
      stderr: error.stderr || error.message,
      code: error.code || 1,
    };
  }
}

async function defaultReadText(key) {
  try {
    return await fs.readFile(WIFI_FILES[key], "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function defaultReadUdev(ifname) {
  const result = await defaultCommand("udevadm", [
    "info",
    "-q",
    "property",
    "-p",
    path.posix.join("/sys/class/net", ifname),
  ]);
  return parseProperties(result.stdout);
}

function normalizeServiceState(results) {
  const rawState = (result) => {
    const value = String(result?.stdout || "").trim();
    return value || "unknown";
  };
  const activeState = rawState(results.active);
  const enabledState = rawState(results.enabled);
  const failedState = rawState(results.failed);

  return {
    active:
      activeState === "active"
        ? true
        : activeState === "unknown"
          ? null
          : false,
    enabled:
      enabledState === "enabled"
        ? true
        : enabledState === "disabled"
          ? false
          : null,
    failed:
      failedState === "failed"
        ? true
        : failedState === "unknown"
          ? null
          : false,
    activeState,
    enabledState,
    failedState,
  };
}

async function serviceState(command, name) {
  const [active, enabled, failed] = await Promise.all([
    command("systemctl", ["is-active", name]),
    command("systemctl", ["is-enabled", name]),
    command("systemctl", ["is-failed", name]),
  ]);
  return normalizeServiceState({ active, enabled, failed });
}

function createSystemCollector(dependencies = {}) {
  const command = dependencies.command || defaultCommand;
  const hostname = dependencies.hostname || os.hostname;
  const listNetInterfaces =
    dependencies.listNetInterfaces || (() => fs.readdir("/sys/class/net"));
  const readUdev = dependencies.readUdev || defaultReadUdev;
  const readText = dependencies.readText || defaultReadText;
  const readHostapdConfig = dependencies.readHostapdConfig || (() => readText("hostapd"));

  return async function collectSnapshot() {
    const [linksResult, addressesResult, routesResult, nmcliResult, ifnames] =
      await Promise.all([
        command("ip", ["-j", "link", "show"]),
        command("ip", ["-j", "address", "show"]),
        command("ip", ["-j", "route", "show"]),
        command("nmcli", [
          "-t",
          "-f",
          "DEVICE,TYPE,STATE,CONNECTION",
          "device",
          "status",
        ]),
        listNetInterfaces(),
      ]);

    const links = JSON.parse(linksResult.stdout || "[]");
    const addresses = JSON.parse(addressesResult.stdout || "[]");
    const routes = JSON.parse(routesResult.stdout || "[]");
    const nmcli = parseNmcliDevices(nmcliResult.stdout);
    const addressByName = new Map(addresses.map((item) => [item.ifname, item]));
    const linkByName = new Map(links.map((item) => [item.ifname, item]));
    const defaultRoute = routes.find((route) => route.dst === "default");

    const ethernetNames = ifnames.filter((ifname) => {
      const device = nmcli.get(ifname);
      return device?.type === "ethernet";
    });
    const wiredInterfaces = await Promise.all(
      ethernetNames.map(async (ifname) => {
        const properties = await readUdev(ifname);
        const link = linkByName.get(ifname) || {};
        const address = addressByName.get(ifname) || {};
        const networkManager = nmcli.get(ifname) || {};
        return {
          ifname,
          mac: link.address || null,
          bus:
            properties.ID_BUS ||
            (String(properties.ID_PATH || "").startsWith("platform-")
              ? "platform"
              : null),
          driver: properties.ID_NET_DRIVER || null,
          model: properties.ID_MODEL || null,
          vendor: properties.ID_VENDOR || null,
          path: properties.ID_PATH || null,
          defaultRoute: defaultRoute?.dev === ifname,
          gateway: defaultRoute?.dev === ifname ? defaultRoute.gateway || null : null,
          addresses: (address.addr_info || [])
            .filter((item) => item.family === "inet")
            .map((item) => `${item.local}/${item.prefixlen}`),
          link: {
            up: (link.flags || []).includes("UP"),
            carrier: (link.flags || []).includes("LOWER_UP"),
            operstate: link.operstate || null,
          },
          networkManager: {
            managed: networkManager.state !== "unmanaged",
            state: networkManager.state || "unknown",
            connection: networkManager.connection || null,
          },
        };
      })
    );

    const wlanLink = linkByName.get("wlan0");
    const wlanAddress = addressByName.get("wlan0") || {};
    const wlanNmcli = nmcli.get("wlan0") || {};
    const [unmanaged, networkd, hostapd, dnsmasq, networkdService, hostapdService, dnsmasqService] =
      await Promise.all([
        readText("unmanaged"),
        readText("networkd"),
        readHostapdConfig(),
        readText("dnsmasq"),
        serviceState(command, "systemd-networkd"),
        serviceState(command, "hostapd"),
        serviceState(command, "dnsmasq"),
      ]);

    return {
      hostname: hostname(),
      wiredInterfaces,
      wifiFiles: { unmanaged, networkd, hostapd, dnsmasq },
      wifiOwnership: {
        networkManagerManaged: wlanNmcli.state !== "unmanaged",
      },
      wifiServices: {
        networkd: networkdService,
        hostapd: hostapdService,
        dnsmasq: dnsmasqService,
      },
      wifiRuntime: {
        exists: Boolean(wlanLink),
        up: (wlanLink?.flags || []).includes("UP"),
        carrier: (wlanLink?.flags || []).includes("LOWER_UP"),
        addresses: (wlanAddress.addr_info || [])
          .filter((item) => item.family === "inet")
          .map((item) => `${item.local}/${item.prefixlen}`),
      },
    };
  };
}

module.exports = {
  createSystemCollector,
  normalizeServiceState,
  parseNmcliDevices,
  parseProperties,
};
