"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile, spawnSync } = require("node:child_process");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const helper = path.join(__dirname, "..", "privileged", "mlc-networkctl.py");

test("mlc-networkctl expose un plan dry-run strict pour wifi-enable", async () => {
  const { stdout } = await execFileAsync("python", [helper, "wifi-enable", "--dry-run"], {
    input: "{}",
  });
  const result = JSON.parse(stdout);

  assert.equal(result.ok, true);
  assert.equal(result.action, "wifi-enable");
  assert.equal(result.dryRun, true);
  assert.equal(result.commands.some((command) => command.includes("rfkill unblock wifi")), true);
  assert.equal(result.commands.some((command) => command.includes("hostapd")), true);
});

test("mlc-networkctl refuse une action arbitraire", async () => {
  await assert.rejects(
    () => execFileAsync("python", [helper, "shell", "--dry-run"], { input: "{}" }),
    (error) => {
      const result = JSON.parse(error.stdout);
      return result.error.code === "ACTION_FORBIDDEN";
    }
  );
});

test("mlc-networkctl prépare les fichiers Wi-Fi sans exposer la passphrase", () => {
  const payload = {
    ssid: "MON_WIFI_CACHE",
    hidden: true,
    passphrase: "secret123",
    channel: 7,
    country: "FR",
    apAddress: "10.0.0.1/24",
    dhcp: { start: "10.0.0.50", end: "10.0.0.60", lease: "12h" },
    clientDns: ["8.8.8.8"],
  };
  const result = spawnSync("python", [helper, "wifi-config", "--dry-run"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  const body = JSON.parse(result.stdout);

  assert.equal(result.status, 0);
  assert.equal(body.ok, true);
  assert.equal(body.action, "wifi-config");
  assert.equal(JSON.stringify(body).includes("secret123"), false);
  assert.deepEqual(body.files.sort(), ["dnsmasq", "hostapd", "networkd", "unmanaged"]);
  assert.equal(body.fileModes.hostapd, "0600");
  assert.equal(body.fileGroups.hostapd, "root");
});

test("mlc-networkctl écrit les fichiers au même emplacement que le collecteur de statut", () => {
  const script = `
import importlib.util
import json
import sys
spec = importlib.util.spec_from_file_location("mlc_networkctl", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
payload = {
  "ssid": "MON_WIFI_CACHE", "hidden": True, "passphrase": "secret123",
  "channel": 7, "country": "FR", "apAddress": "10.0.0.1/24",
  "dhcp": {"start": "10.0.0.50", "end": "10.0.0.60", "lease": "12h"},
  "clientDns": ["8.8.8.8"]
}
files = module.render_wifi_files(module.validate_wifi_payload(payload))
print(json.dumps({"dnsmasq": files["dnsmasq"][0].as_posix(), "unmanaged": files["unmanaged"][0].as_posix()}))
`;
  const result = spawnSync("python", ["-c", script, helper], { encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    dnsmasq: "/etc/dnsmasq.conf",
    unmanaged: "/etc/NetworkManager/conf.d/10-unmanaged-wlan0.conf",
  });
});

test("mlc-networkctl refuse les contrôles dans le SSID et la passphrase", () => {
  const base = {
    ssid: "MON_WIFI_CACHE",
    hidden: true,
    passphrase: "secret123",
    channel: 7,
    country: "FR",
    apAddress: "10.0.0.1/24",
    dhcp: { start: "10.0.0.50", end: "10.0.0.60", lease: "12h" },
    clientDns: ["8.8.8.8"],
  };

  for (const payload of [
    { ...base, ssid: "MLC\nctrl_interface=/tmp/pwn" },
    { ...base, passphrase: "secret12\rchannel=1" },
  ]) {
    const result = spawnSync("python", [helper, "wifi-config", "--dry-run"], {
      input: JSON.stringify(payload),
      encoding: "utf8",
    });
    const body = JSON.parse(result.stdout);
    assert.notEqual(result.status, 0);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "ACTION_FAILED");
  }
});

test("mlc-networkctl expurge le contenu hostapd avant de le remettre au service", () => {
  const script = `
import importlib.util
import json
import sys
spec = importlib.util.spec_from_file_location("mlc_networkctl", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps(module.redact_hostapd_config(sys.stdin.read())))
`;
  const rawHostapd = [
    "interface=wlan0",
    "ssid=MON_WIFI_CACHE",
    "country_code=FR",
    "channel=7",
    "ignore_broadcast_ssid=1",
    "wpa_passphrase=secret123",
    "ctrl_interface=/run/hostapd",
    "",
  ].join("\n");
  const result = spawnSync("python", ["-c", script, helper], {
    input: rawHostapd,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  const sanitized = JSON.parse(result.stdout);
  assert.match(sanitized, /ssid=MON_WIFI_CACHE/);
  assert.match(sanitized, /channel=7/);
  assert.match(sanitized, /wpa_passphrase=CONFIGURED/);
  assert.doesNotMatch(sanitized, /secret123|ctrl_interface/);
});

test("mlc-networkctl prépare un profil filaire par rôle", () => {
  const payload = {
    role: "controlLan",
    mode: "static",
    address: "192.168.50.10/24",
    gateway: null,
    dns: [],
    ifname: "eth0",
  };
  const result = spawnSync("python", [helper, "wired-config", "--dry-run"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  const body = JSON.parse(result.stdout);

  assert.equal(result.status, 0);
  assert.equal(body.ok, true);
  assert.equal(body.action, "wired-config");
  assert.equal(body.commands.some((command) => command.includes("mlc-control-lan")), true);
  assert.equal(body.commands.some((command) => command.includes("ipv4.never-default yes")), true);
});
