#!/usr/bin/env python3
"""Helper privilégié strict pour le réseau local du MLC Companion."""

from __future__ import annotations

import ipaddress
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ACTIVE_NETWORK = Path("/etc/systemd/network/40-wifi.network")
DISABLED_NETWORK = Path("/etc/systemd/network/40-wifi.network.disabled")
UNMANAGED_FILE = Path("/etc/NetworkManager/conf.d/10-unmanaged-wlan0.conf")
HOSTAPD_FILE = Path("/etc/hostapd/hostapd.conf")
DNSMASQ_FILE = Path("/etc/dnsmasq.conf")
BACKUP_ROOT = Path("/var/backups/mlc-networkctl")
ALLOWED_ACTIONS = {"wifi-enable", "wifi-disable", "wifi-config", "wifi-status", "wired-config"}


def emit(payload: dict, code: int = 0) -> int:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    return code


def read_payload() -> dict:
    raw = sys.stdin.read(65537)
    if len(raw) > 65536:
        raise ValueError("Payload trop volumineux")
    if not raw.strip():
        return {}
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError("Payload JSON objet requis")
    return value


def command_plan(action: str) -> list[list[str]]:
    if action == "wifi-enable":
        return [
            ["systemctl", "enable", "--now", "systemd-networkd"],
            ["rfkill", "unblock", "wifi"],
            ["ip", "link", "set", "wlan0", "up"],
            ["networkctl", "reload"],
            ["networkctl", "reconfigure", "wlan0"],
            ["systemctl", "enable", "--now", "dnsmasq"],
            ["systemctl", "enable", "--now", "hostapd"],
        ]
    if action == "wifi-disable":
        return [
            ["systemctl", "disable", "--now", "hostapd"],
            ["systemctl", "disable", "--now", "dnsmasq"],
            ["networkctl", "reload"],
            ["ip", "address", "flush", "dev", "wlan0", "scope", "global"],
            ["ip", "link", "set", "wlan0", "down"],
        ]
    return [
        ["networkctl", "reload"],
        ["networkctl", "reconfigure", "wlan0"],
        ["systemctl", "try-restart", "dnsmasq"],
        ["systemctl", "try-restart", "hostapd"],
    ]


def move_network_file(action: str, dry_run: bool, changes: list[str]) -> None:
    if action == "wifi-enable":
        if DISABLED_NETWORK.exists() and not ACTIVE_NETWORK.exists():
            changes.append(f"restore {ACTIVE_NETWORK}")
            if not dry_run:
                DISABLED_NETWORK.replace(ACTIVE_NETWORK)
        elif not ACTIVE_NETWORK.exists():
            raise RuntimeError("Configuration networkd Wi-Fi absente")
    elif action == "wifi-disable" and ACTIVE_NETWORK.exists():
        changes.append(f"disable {ACTIVE_NETWORK}")
        if not dry_run:
            ACTIVE_NETWORK.replace(DISABLED_NETWORK)


def redact_hostapd_config(raw: str) -> str:
    """Expose uniquement l'état Wi-Fi nécessaire, jamais la passphrase."""
    allowed = {
        "interface",
        "ssid",
        "country_code",
        "channel",
        "ignore_broadcast_ssid",
    }
    lines: list[str] = []
    passphrase_configured = False
    for line in raw.splitlines():
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key == "wpa_passphrase" or (key == "include" and value.strip() == "/etc/hostapd/hostapd.secret.conf"):
            passphrase_configured = True
        elif key in allowed:
            lines.append(f"{key}={value.strip()}")
    if passphrase_configured:
        lines.append("wpa_passphrase=CONFIGURED")
    return "\n".join(lines) + ("\n" if lines else "")


def validate_wifi_payload(payload: dict) -> dict:
    required = {"ssid", "hidden", "passphrase", "channel", "country", "apAddress", "dhcp", "clientDns"}
    if set(payload) != required:
        raise ValueError("Champs de configuration Wi-Fi invalides")

    ssid = payload["ssid"]
    password = payload["passphrase"]
    country = payload["country"]
    channel = payload["channel"]
    dhcp = payload["dhcp"]
    dns = payload["clientDns"]
    if (
        not isinstance(ssid, str)
        or not 1 <= len(ssid.encode("utf-8")) <= 32
        or any(ord(char) < 32 or ord(char) == 127 for char in ssid)
    ):
        raise ValueError("SSID invalide")
    if (
        not isinstance(password, str)
        or not 8 <= len(password) <= 63
        or any(ord(char) < 32 or ord(char) == 127 for char in password)
    ):
        raise ValueError("Passphrase invalide")
    if not isinstance(payload["hidden"], bool):
        raise ValueError("hidden doit être booléen")
    if not isinstance(channel, int) or not 1 <= channel <= 13:
        raise ValueError("Canal invalide")
    if not isinstance(country, str) or not re.fullmatch(r"[A-Z]{2}", country):
        raise ValueError("Code pays invalide")
    if not isinstance(dhcp, dict) or set(dhcp) != {"start", "end", "lease"}:
        raise ValueError("Configuration DHCP invalide")
    if not isinstance(dns, list) or not dns:
        raise ValueError("DNS client requis")

    interface = ipaddress.ip_interface(payload["apAddress"])
    if interface.version != 4:
        raise ValueError("Adresse AP IPv4 requise")
    start = ipaddress.ip_address(dhcp["start"])
    end = ipaddress.ip_address(dhcp["end"])
    if start.version != 4 or end.version != 4 or start not in interface.network or end not in interface.network:
        raise ValueError("Plage DHCP hors sous-réseau")
    if int(start) > int(end) or int(start) <= int(interface.ip) <= int(end):
        raise ValueError("Plage DHCP incohérente")
    if not isinstance(dhcp["lease"], str) or not re.fullmatch(r"\d+[smhdw]", dhcp["lease"]):
        raise ValueError("Bail DHCP invalide")
    for server in dns:
        if ipaddress.ip_address(server).version != 4:
            raise ValueError("DNS IPv4 invalide")

    return {
        **payload,
        "interface": interface,
        "dhcpStart": start,
        "dhcpEnd": end,
        "dns": dns,
    }


def render_wifi_files(config: dict) -> dict[str, tuple[Path, str, int]]:
    interface = config["interface"]
    network_target = DISABLED_NETWORK if DISABLED_NETWORK.exists() and not ACTIVE_NETWORK.exists() else ACTIVE_NETWORK
    hidden = 1 if config["hidden"] else 0
    dns = ",".join(config["dns"])
    return {
        "unmanaged": (
            UNMANAGED_FILE,
            "[keyfile]\nunmanaged-devices=interface-name:wlan0\n",
            0o644,
        ),
        "networkd": (
            network_target,
            f"[Match]\nName=wlan0\n\n[Network]\nAddress={interface.with_prefixlen}\nConfigureWithoutCarrier=yes\n",
            0o644,
        ),
        "hostapd": (
            HOSTAPD_FILE,
            "\n".join([
                "interface=wlan0",
                "driver=nl80211",
                f"ssid={config['ssid']}",
                f"country_code={config['country']}",
                "hw_mode=g",
                f"channel={config['channel']}",
                "ieee80211n=1",
                "wmm_enabled=1",
                "auth_algs=1",
                f"ignore_broadcast_ssid={hidden}",
                "wpa=2",
                f"wpa_passphrase={config['passphrase']}",
                "wpa_key_mgmt=WPA-PSK",
                "rsn_pairwise=CCMP",
                "",
            ]),
            0o600,
        ),
        "dnsmasq": (
            DNSMASQ_FILE,
            "\n".join([
                "interface=wlan0",
                "bind-interfaces",
                f"dhcp-range={config['dhcpStart']},{config['dhcpEnd']},{interface.network.netmask},{config['dhcp']['lease']}",
                f"dhcp-option=3,{interface.ip}",
                f"dhcp-option=6,{dns}",
                "",
            ]),
            0o644,
        ),
    }


def backup_and_write(files: dict[str, tuple[Path, str, int]]) -> list[str]:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = BACKUP_ROOT / stamp
    changes: list[str] = []
    for name, (target, content, mode) in files.items():
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            backup.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, backup / f"{name}.conf")
        fd, temporary = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            os.chmod(temporary, mode)
            os.replace(temporary, target)

        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
        changes.append(str(target))
    return changes


def validate_wired_payload(payload: dict) -> dict:
    required = {"role", "mode", "address", "gateway", "dns", "ifname"}
    if set(payload) != required:
        raise ValueError("Champs de configuration filaire invalides")
    role = payload["role"]
    mode = payload["mode"]
    if role not in {"controlLan", "externalAccess"}:
        raise ValueError("Rôle filaire invalide")
    if mode not in {"dhcp", "static"}:
        raise ValueError("Mode filaire invalide")
    if not isinstance(payload["ifname"], str) or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,15}", payload["ifname"]):
        raise ValueError("Interface invalide")
    dns = payload["dns"]
    if not isinstance(dns, list):
        raise ValueError("Liste DNS invalide")
    for server in dns:
        if ipaddress.ip_address(server).version != 4:
            raise ValueError("DNS IPv4 invalide")
    if mode == "static":
        interface = ipaddress.ip_interface(payload["address"])
        if interface.version != 4:
            raise ValueError("Adresse IPv4 requise")
        if payload["gateway"]:
            gateway = ipaddress.ip_address(payload["gateway"])
            if gateway.version != 4 or gateway not in interface.network:
                raise ValueError("Passerelle hors sous-réseau")
    else:
        interface = None
        if payload["address"] is not None or payload["gateway"] is not None or dns:
            raise ValueError("DHCP ne doit pas contenir de paramètres statiques")
    return {**payload, "interface": interface}


def verify_interface_role(config: dict) -> None:
    device = Path("/sys/class/net") / config["ifname"] / "device"
    if not device.exists():
        raise ValueError("Interface réseau absente")
    hardware_path = str(device.resolve()).lower()
    is_usb = "usb" in hardware_path
    if config["role"] == "externalAccess" and not is_usb:
        raise ValueError("externalAccess doit cibler l’adaptateur USB")
    if config["role"] == "controlLan" and is_usb:
        raise ValueError("controlLan ne peut pas cibler l’adaptateur USB")


def wired_commands(config: dict) -> tuple[list[str], list[list[str]]]:
    profile = "mlc-control-lan" if config["role"] == "controlLan" else "mlc-external-access"
    add = [
        "nmcli", "connection", "add", "type", "ethernet",
        "ifname", config["ifname"], "con-name", profile,
        "connection.autoconnect", "yes",
    ]
    if config["mode"] == "dhcp":
        add += ["ipv4.method", "auto", "ipv6.method", "auto"]
    else:
        add += ["ipv4.method", "manual", "ipv4.addresses", config["address"], "ipv6.method", "auto"]
        if config["gateway"]:
            add += ["ipv4.gateway", config["gateway"]]
        if config["dns"]:
            add += ["ipv4.dns", ",".join(config["dns"])]
        if config["role"] == "controlLan":
            add += ["ipv4.never-default", "yes"]
    return profile, [
        ["nmcli", "connection", "delete", profile],
        add,
        ["nmcli", "connection", "up", profile, "ifname", config["ifname"]],
    ]


def apply_wired(config: dict, commands: list[list[str]]) -> None:
    verify_interface_role(config)
    subprocess.run(commands[0], check=False, text=True, capture_output=True, timeout=20)
    for command in commands[1:]:
        subprocess.run(command, check=True, text=True, capture_output=True, timeout=30)


def main(argv: list[str]) -> int:
    action = argv[1] if len(argv) >= 2 else ""
    dry_run = len(argv) == 3 and argv[2] == "--dry-run"
    if len(argv) not in {2, 3} or (len(argv) == 3 and not dry_run):
        return emit({"ok": False, "error": {"code": "USAGE", "message": "Usage invalide"}}, 2)
    if action not in ALLOWED_ACTIONS:
        return emit({"ok": False, "error": {"code": "ACTION_FORBIDDEN", "message": "Action interdite"}}, 2)
    if not dry_run and os.geteuid() != 0:
        return emit({"ok": False, "error": {"code": "ROOT_REQUIRED", "message": "Privilèges root requis"}}, 1)

    changes: list[str] = []
    commands: list[list[str]] = []
    try:
        files = None
        if action == "wifi-config":
            commands = command_plan(action)
            files = render_wifi_files(validate_wifi_payload(read_payload()))
            if not dry_run:
                changes.extend(backup_and_write(files))
            else:
                changes.append("configuration files (simulation)")
        elif action == "wifi-status":
            try:
                hostapd = redact_hostapd_config(HOSTAPD_FILE.read_text(encoding="utf-8"))
            except FileNotFoundError:
                hostapd = ""
            return emit({"ok": True, "action": action, "hostapd": hostapd})
        elif action == "wired-config":
            config = validate_wired_payload(read_payload())
            profile, commands = wired_commands(config)
            changes.append(f"profile {profile}")
            if not dry_run:
                apply_wired(config, commands)
        else:
            commands = command_plan(action)
            if not dry_run:
                move_network_file(action, False, changes)
            else:
                changes.append("networkd file transition (simulation)")

        if action != "wired-config":
            for command in commands:
                if not dry_run:
                    subprocess.run(command, check=True, text=True, capture_output=True, timeout=20)

        response = {
            "ok": True,
            "action": action,
            "changed": bool(changes or commands),
            "dryRun": dry_run,
            "changes": changes,
            "commands": [shlex.join(command) for command in commands],
        }
        if files is not None:
            response["files"] = sorted(files)
            response["fileModes"] = {
                name: format(definition[2], "04o") for name, definition in files.items()
            }
            response["fileGroups"] = {"hostapd": "root"}
        return emit(response)

    except (ValueError, TypeError, json.JSONDecodeError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        return emit({"ok": False, "action": action, "error": {"code": "ACTION_FAILED", "message": str(error)}}, 1)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
