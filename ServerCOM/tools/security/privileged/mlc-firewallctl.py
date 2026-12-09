#!/usr/bin/env python3
"""Helper root borné pour les opérations UFW de MLC Companion."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from typing import Any

UFW = "/usr/sbin/ufw"
ALLOWED_ACTIONS = {"interface-control", "add-rule", "delete-rule", "set-base-policy", "status", "rules"}
IFNAME = re.compile(r"^[A-Za-z0-9_.:-]{1,15}$")
IPV4_OR_CIDR = re.compile(r"^(?:\d{1,3}\.){3}\d{1,3}(?:/\d{1,2})?$")


def emit(payload: dict[str, Any], code: int = 0) -> int:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    return code


def read_payload() -> dict[str, Any]:
    if sys.stdin.isatty():
        return {}
    raw = sys.stdin.buffer.read(65_537)
    if len(raw) > 65_536:
        raise ValueError("Payload trop volumineux")
    if not raw:
        return {}
    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("Payload JSON objet requis")
    return payload


def require_interface(value: Any) -> str:
    if not isinstance(value, str) or not IFNAME.fullmatch(value):
        raise ValueError("Interface invalide")
    return value


def require_port(value: Any) -> str:
    if isinstance(value, int) and 1 <= value <= 65_535:
        return str(value)
    if isinstance(value, str) and value.isdecimal() and 1 <= int(value) <= 65_535:
        return value
    raise ValueError("Port invalide")


def require_ip(value: Any) -> str:
    if not isinstance(value, str) or not IPV4_OR_CIDR.fullmatch(value):
        raise ValueError("Adresse IP invalide")
    octets = value.split("/")[0].split(".")
    if any(int(octet) > 255 for octet in octets):
        raise ValueError("Adresse IP invalide")
    return value


def interface_control(payload: dict[str, Any]) -> list[str]:
    if set(payload) != {"interfaceName", "action"}:
        raise ValueError("Champs interface-control invalides")
    interface = require_interface(payload["interfaceName"])
    if payload["action"] == "allow-ssh":
        return [UFW, "allow", "in", "on", interface, "to", "any", "port", "22"]
    if payload["action"] == "deny-all":
        return [UFW, "deny", "in", "on", interface]
    raise ValueError("Action interface invalide")


def add_rule(payload: dict[str, Any]) -> list[str]:
    if set(payload) != {"interfaceName", "ip", "port", "proto", "action"}:
        raise ValueError("Champs règle invalides")
    interface = require_interface(payload["interfaceName"])
    if payload["action"] not in {"allow", "deny"}:
        raise ValueError("Action règle invalide")
    command = [UFW, payload["action"], "in", "on", interface]
    ip = payload["ip"]
    port = payload["port"]
    proto = payload["proto"]
    if ip is not None:
        command += ["from", require_ip(ip)]
    if port is not None:
        command += ["to", "any", "port", require_port(port)]
        if proto not in {"tcp", "udp"}:
            raise ValueError("Protocole invalide")
        command += ["proto", proto]
    elif proto is not None:
        raise ValueError("Protocole sans port interdit")
    if ip is None and port is None:
        raise ValueError("IP ou port requis")
    return command


def delete_rule(payload: dict[str, Any]) -> list[str]:
    if set(payload) != {"ruleId"} or not isinstance(payload["ruleId"], str) or not payload["ruleId"].isdecimal() or int(payload["ruleId"]) < 1:
        raise ValueError("Identifiant de règle invalide")
    return [UFW, "--force", "delete", payload["ruleId"]]


def set_base_policy(payload: dict[str, Any]) -> list[list[str]]:
    if payload != {"mode": "full-open"}:
        raise ValueError("Politique de base invalide")
    return [
        [UFW, "default", "allow", "incoming"],
        [UFW, "default", "allow", "outgoing"],
        [UFW, "--force", "enable"],
    ]


def commands_for(action: str, payload: dict[str, Any]) -> list[list[str]]:
    if action == "set-base-policy":
        return set_base_policy(payload)
    return [command_for(action, payload)]


def command_for(action: str, payload: dict[str, Any]) -> list[str]:
    if action == "interface-control":
        return interface_control(payload)
    if action == "add-rule":
        return add_rule(payload)
    if action == "delete-rule":
        return delete_rule(payload)
    if payload:
        raise ValueError("Ce endpoint n'accepte pas de payload")
    return [UFW, "status", "verbose" if action == "status" else "numbered"]


def main(argv: list[str]) -> int:
    action = argv[1] if len(argv) >= 2 else ""
    dry_run = len(argv) == 3 and argv[2] == "--dry-run"
    if action not in ALLOWED_ACTIONS or len(argv) not in {2, 3} or (len(argv) == 3 and not dry_run):
        return emit({"ok": False, "error": {"code": "USAGE", "message": "Usage invalide"}}, 2)
    try:
        commands = commands_for(action, read_payload())
        if dry_run:
            body = {"ok": True, "action": action, "dryRun": True}
            body["commands" if len(commands) > 1 else "command"] = commands if len(commands) > 1 else commands[0]
            return emit(body)
        if os.geteuid() != 0:
            return emit({"ok": False, "error": {"code": "ROOT_REQUIRED", "message": "Privilèges root requis"}}, 1)
        output = "".join(subprocess.run(command, check=True, text=True, capture_output=True, timeout=20).stdout for command in commands)
        return emit({"ok": True, "action": action, "output": output})
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError, OSError, subprocess.SubprocessError) as error:
        return emit({"ok": False, "error": {"code": "PAYLOAD_INVALID", "message": str(error)}}, 1)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
