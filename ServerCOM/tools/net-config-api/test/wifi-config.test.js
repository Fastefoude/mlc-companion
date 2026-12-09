"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { parseWifiConfig } = require("../lib/wifi-config");

test("parseWifiConfig retourne la configuration sans exposer la passphrase", () => {
  const result = parseWifiConfig({
    unmanaged: "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
    networkd: "[Match]\nName=wlan0\n\n[Network]\nAddress=10.0.0.1/24\nConfigureWithoutCarrier=yes\n",
    hostapd: "interface=wlan0\nssid=MON_WIFI_CACHE\nignore_broadcast_ssid=1\ncountry_code=FR\nchannel=7\nwpa_passphrase=secret123\n",
    dnsmasq: "interface=wlan0\ndhcp-range=10.0.0.50,10.0.0.60,255.255.255.0,12h\ndhcp-option=6,8.8.8.8\n",
  });

  assert.equal(result.configured, true);
  assert.equal(result.config.ssid, "MON_WIFI_CACHE");
  assert.equal(result.config.hidden, true);
  assert.equal(result.config.channel, 7);
  assert.equal(result.config.apAddress, "10.0.0.1/24");
  assert.equal(result.config.dhcpStart, "10.0.0.50");
  assert.equal(result.config.passphraseConfigured, true);
  assert.equal(JSON.stringify(result).includes("secret123"), false);
});

test("parseWifiConfig refuse des fichiers présents mais incomplets", () => {
  const result = parseWifiConfig({
    unmanaged: "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
    networkd: "[Network]\n",
    hostapd: "interface=wlan0\n",
    dnsmasq: "interface=wlan0\n",
  });

  assert.equal(result.configured, false);
});

test("parseWifiConfig reconnaît wlan0 dans une règle unmanaged multi-interface", () => {
  const result = parseWifiConfig({
    unmanaged:
      "[keyfile]\nunmanaged-devices=interface-name:docker0;interface-name:wlan0\n",
    networkd: "[Network]\nAddress=10.0.0.1/24\n",
    hostapd: "interface=wlan0\nssid=AP\nwpa_passphrase=secret123\n",
    dnsmasq: "interface=wlan0\ndhcp-range=10.0.0.50,10.0.0.60,255.255.255.0,12h\n",
  });

  assert.equal(result.ownership.unmanagedRulePresent, true);
});

test("parseWifiConfig refuse des valeurs présentes mais invalides ou ciblant une autre interface", () => {
  const result = parseWifiConfig({
    unmanaged: "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
    networkd:
      "[Match]\nName=eth999\n[Network]\nAddress=garbage\n",
    hostapd:
      "interface=wlan0\nssid=AP\nchannel=garbage\nwpa_passphrase=x\n",
    dnsmasq:
      "interface=wlan0\ndhcp-range=garbage,10.0.0.60,255.255.255.0,12h\n",
  });

  assert.equal(result.configured, false);
  assert.equal(result.validationErrors.length > 0, true);
});

test("parseWifiConfig refuse une plage DHCP hors du sous-réseau AP", () => {
  const result = parseWifiConfig({
    unmanaged: "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
    networkd: "[Match]\nName=wlan0\n[Network]\nAddress=10.0.0.1/24\n",
    hostapd:
      "interface=wlan0\nssid=AP\nchannel=7\nwpa_passphrase=secret123\n",
    dnsmasq:
      "interface=wlan0\ndhcp-range=192.168.1.10,192.168.1.20,255.255.255.0,12h\n",
  });

  assert.equal(result.configured, false);
  assert.equal(result.validationErrors.includes("dhcp_range_outside_ap_subnet"), true);
});

test("parseWifiConfig exige exactement quatre champs dans dhcp-range", () => {
  for (const range of [
    "10.0.0.50,10.0.0.60,,12h",
    "10.0.0.50,10.0.0.60,255.255.255.0,12h,garbage",
  ]) {
    const result = parseWifiConfig({
      unmanaged: "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
      networkd: "[Match]\nName=wlan0\n[Network]\nAddress=10.0.0.1/24\n",
      hostapd:
        "interface=wlan0\nssid=AP\nchannel=7\nwpa_passphrase=secret123\n",
      dnsmasq: `interface=wlan0\ndhcp-range=${range}\n`,
    });

    assert.equal(result.configured, false, range);
    assert.equal(
      result.validationErrors.includes("dhcp_range_format_invalid"),
      true,
      range
    );
  }
});
