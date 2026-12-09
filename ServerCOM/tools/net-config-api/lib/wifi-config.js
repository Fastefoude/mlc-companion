"use strict";

const { validateParsedWifiConfig } = require("./validators");

function parseKeyValue(text = "") {
  const result = {};
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 0) continue;
    result[trimmed.slice(0, separator).trim()] = trimmed
      .slice(separator + 1)
      .trim();
  }
  return result;
}

function parseWifiConfig(files = {}) {
  const unmanaged = parseKeyValue(files.unmanaged);
  const networkd = parseKeyValue(files.networkd);
  const hostapd = parseKeyValue(files.hostapd);
  const dnsmasq = parseKeyValue(files.dnsmasq);
  const dhcpRange = String(dnsmasq["dhcp-range"] || "").split(",");
  const passphraseConfigured = Boolean(
    hostapd.wpa_passphrase ||
      hostapd.include === "/etc/hostapd/hostapd.secret.conf"
  );

  const validation = validateParsedWifiConfig({
    networkName: networkd.Name,
    apAddress: networkd.Address,
    hostapdInterface: hostapd.interface,
    ssid: hostapd.ssid,
    passphrase: hostapd.wpa_passphrase,
    passphraseConfigured,
    channel: hostapd.channel,
    dnsmasqInterface: dnsmasq.interface,
    dhcpStart: dhcpRange[0],
    dhcpEnd: dhcpRange[1],
    dhcpNetmask: dhcpRange[2],
    dhcpLease: dhcpRange[3],
    dhcpFieldCount: dhcpRange.length,
  });
  const unmanagedDevices = String(unmanaged["unmanaged-devices"] || "")
    .split(";")
    .map((value) => value.trim());

  return {
    configured: validation.ok,
    validationErrors: validation.errors,
    config: {
      ssid: hostapd.ssid || null,
      hidden: hostapd.ignore_broadcast_ssid === "1",
      country: hostapd.country_code || null,
      channel: hostapd.channel ? Number(hostapd.channel) : null,
      apAddress: networkd.Address || null,
      dhcpStart: dhcpRange[0] || null,
      dhcpEnd: dhcpRange[1] || null,
      dhcpLease: dhcpRange[3] || null,
      clientDns: dnsmasq["dhcp-option"]?.startsWith("6,")
        ? dnsmasq["dhcp-option"].slice(2).split(",").filter(Boolean)
        : [],
      passphraseConfigured,
    },
    ownership: {
      unmanagedRulePresent: unmanagedDevices.includes("interface-name:wlan0"),
    },
  };
}

module.exports = { parseKeyValue, parseWifiConfig };
