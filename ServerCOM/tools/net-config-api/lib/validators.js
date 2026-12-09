"use strict";

const net = require("node:net");

function ipToInt(ip) {
  return ip
    .split(".")
    .map(Number)
    .reduce((value, octet) => ((value << 8) | octet) >>> 0, 0);
}

function intToIp(value) {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join(".");
}

function containsControlCharacters(value) {
  return /[\x00-\x1f\x7f]/u.test(String(value || ""));
}

function parseCidr(value) {
  const [address, prefixText, ...extra] = String(value || "").split("/");
  const prefix = Number(prefixText);
  if (
    extra.length ||
    net.isIP(address) !== 4 ||
    !Number.isInteger(prefix) ||
    prefix < 0 ||
    prefix > 32
  ) {
    return null;
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { address, prefix, mask, network: ipToInt(address) & mask };
}

function validateParsedWifiConfig(input) {
  const errors = [];
  const cidr = parseCidr(input.apAddress);
  const channel = Number(input.channel);
  const passphraseLength = String(input.passphrase || "").length;
  const passphraseValid =
    input.passphraseConfigured === true ||
    (passphraseLength >= 8 && passphraseLength <= 63);
  const ssidLength = Buffer.byteLength(String(input.ssid || ""), "utf8");
  const dhcpStartValid = net.isIP(input.dhcpStart) === 4;
  const dhcpEndValid = net.isIP(input.dhcpEnd) === 4;

  if (input.networkName !== "wlan0") errors.push("networkd_interface_invalid");
  if (!cidr) errors.push("ap_address_invalid");
  if (input.hostapdInterface !== "wlan0") errors.push("hostapd_interface_invalid");
  if (ssidLength < 1 || ssidLength > 32 || containsControlCharacters(input.ssid)) {
    errors.push("ssid_invalid");
  }
  if (!passphraseValid || containsControlCharacters(input.passphrase)) {
    errors.push("passphrase_invalid");
  }
  if (!Number.isInteger(channel) || channel < 1 || channel > 13) {
    errors.push("channel_invalid");
  }
  if (input.dnsmasqInterface !== "wlan0") errors.push("dnsmasq_interface_invalid");
  if (input.dhcpFieldCount !== 4 || !input.dhcpNetmask) {
    errors.push("dhcp_range_format_invalid");
  }
  if (!dhcpStartValid || !dhcpEndValid) errors.push("dhcp_range_invalid");
  if (!/^\d+[smhdw]$/.test(String(input.dhcpLease || ""))) {
    errors.push("dhcp_lease_invalid");
  }

  if (cidr && dhcpStartValid && dhcpEndValid) {
    const start = ipToInt(input.dhcpStart);
    const end = ipToInt(input.dhcpEnd);
    if ((start & cidr.mask) !== cidr.network || (end & cidr.mask) !== cidr.network) {
      errors.push("dhcp_range_outside_ap_subnet");
    }
    if (start > end) errors.push("dhcp_range_order_invalid");
    const ap = ipToInt(cidr.address);
    if (ap >= start && ap <= end) errors.push("ap_address_inside_dhcp_range");
    if (input.dhcpNetmask && input.dhcpNetmask !== intToIp(cidr.mask)) {
      errors.push("dhcp_netmask_mismatch");
    }
  }

  return { ok: errors.length === 0, errors };
}

function validateWifiConfig(input) {
  if (!input || typeof input !== "object") {
    return { ok: false, errors: ["configuration_required"] };
  }
  const dhcp = input.dhcp || {};
  const cidr = parseCidr(input.apAddress);
  const parsed = {
    networkName: "wlan0",
    apAddress: input.apAddress,
    hostapdInterface: "wlan0",
    ssid: input.ssid,
    passphrase: input.passphrase,
    channel: input.channel,
    dnsmasqInterface: "wlan0",
    dhcpStart: dhcp.start,
    dhcpEnd: dhcp.end,
    dhcpNetmask: cidr ? intToIp(cidr.mask) : null,
    dhcpLease: dhcp.lease,
    dhcpFieldCount: 4,
  };
  const result = validateParsedWifiConfig(parsed);
  const errors = [...result.errors];
  if (!/^[A-Z]{2}$/.test(String(input.country || ""))) {
    errors.push("country_invalid");
  }
  if (typeof input.hidden !== "boolean") errors.push("hidden_invalid");
  if (
    !Array.isArray(input.clientDns) ||
    input.clientDns.length < 1 ||
    input.clientDns.some((value) => net.isIP(value) !== 4)
  ) {
    errors.push("client_dns_invalid");
  }
  const ok = errors.length === 0;
  return {
    ok,
    errors,
    value: ok ? { ...input, channel: Number(input.channel) } : null,
  };
}

function validateWiredConfig(input) {
  const errors = [];
  if (!input || typeof input !== "object") {
    return { ok: false, errors: ["configuration_required"], value: null };
  }
  if (!new Set(["controlLan", "externalAccess"]).has(input.role)) {
    errors.push("role_invalid");
  }
  if (!new Set(["dhcp", "static"]).has(input.mode)) {
    errors.push("mode_invalid");
  }
  const dns = Array.isArray(input.dns) ? input.dns : [];
  if (dns.some((value) => net.isIP(value) !== 4)) errors.push("dns_invalid");

  let cidr = null;
  if (input.mode === "static") {
    cidr = parseCidr(input.address);
    if (!cidr) errors.push("address_invalid");
    if (input.gateway && net.isIP(input.gateway) !== 4) errors.push("gateway_invalid");
    if (
      cidr &&
      input.gateway &&
      (ipToInt(input.gateway) & cidr.mask) !== cidr.network
    ) {
      errors.push("gateway_outside_subnet");
    }
  }

  const ok = errors.length === 0;
  return {
    ok,
    errors,
    value: ok
      ? {
          role: input.role,
          mode: input.mode,
          address: input.mode === "static" ? input.address : null,
          gateway: input.mode === "static" ? input.gateway || null : null,
          dns: input.mode === "static" ? dns : [],
        }
      : null,
  };
}

module.exports = {
  parseCidr,
  validateParsedWifiConfig,
  validateWifiConfig,
  validateWiredConfig,
};
