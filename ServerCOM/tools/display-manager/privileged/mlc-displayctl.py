#!/usr/bin/env python3
"""Helper root borné pour la configuration kiosk Display Manager."""

import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path

PRODUCTION_AUTOSTART = Path("/home/kiosk/.config/labwc/autostart")
PRODUCTION_RC_XML = Path("/home/kiosk/.config/labwc/rc.xml")
ALLOWED_ACTIONS = {"status", "set-rotation", "set-sleep"}
ALLOWED_ROTATIONS = {0, 90, 180, 270}
ALLOWED_SLEEP_MINUTES = {1, 5, 10, 15}
ROTATION_PATTERN = re.compile(r"^\s*wlr-randr --output (\S+) --transform (0|90|180|270)\s*$")
TIMEOUT_PATTERN = re.compile(r"timeout\s+(\d+)\s+'wlr-randr --output (\S+) --off'")
RESUME_PATTERN = re.compile(r"resume\s+'wlr-randr --output (\S+) --on(?: --transform (0|90|180|270))?'")
TOUCH_BLOCK_START = "  <!-- display-manager-touch:start -->"
TOUCH_BLOCK_END = "  <!-- display-manager-touch:end -->"
TOUCH_DEVICE_CATEGORY = "touch"
LEGACY_GOODIX_TOUCH_BLOCK = re.compile(
    r'(?:^|\n)[ \t]{2}<libinput>\n[ \t]{4}<device category="Goodix Capacitive TouchScreen">\n'
    r'[ \t]{6}<calibrationMatrix>[^<]+</calibrationMatrix>\n[ \t]{4}</device>\n[ \t]{2}</libinput>'
)
TOUCH_MATRICES = {
    0: "1 0 0 0 1 0",
    90: "0 -1 1 1 0 0",
    180: "-1 0 1 0 -1 1",
    270: "0 1 0 -1 0 1",
}
MAX_PAYLOAD_BYTES = 16 * 1024


class HelperError(Exception):
    def __init__(self, code, message, details=None):
        super().__init__(message)
        self.code = code
        self.details = details or []


def selected_paths():
    """Les variables de test sont ignorées lorsque le helper est réellement root."""
    get_effective_uid = getattr(os, "geteuid", lambda: -1)
    if get_effective_uid() == 0:
        return PRODUCTION_AUTOSTART, PRODUCTION_RC_XML
    return (
        Path(os.environ.get("MLC_DISPLAY_AUTOSTART_PATH", str(PRODUCTION_AUTOSTART))),
        Path(os.environ.get("MLC_DISPLAY_RC_XML_PATH", str(PRODUCTION_RC_XML))),
    )


def read_payload():
    if sys.stdin.isatty():
        return {}
    raw = sys.stdin.buffer.read(MAX_PAYLOAD_BYTES + 1)
    if len(raw) > MAX_PAYLOAD_BYTES:
        raise HelperError("PAYLOAD_INVALID", "Payload Display Manager trop volumineux")
    if not raw:
        return {}
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise HelperError("PAYLOAD_INVALID", "Payload JSON Display Manager invalide") from error
    if not isinstance(value, dict):
        raise HelperError("PAYLOAD_INVALID", "Payload Display Manager objet requis")
    return value


def config_error(message, details=None):
    return HelperError("DISPLAY_CONFIG_INVALID", message, details)


def parse_autostart(text):
    lines = str(text).replace("\r\n", "\n").split("\n")
    rotations = []
    for index, line in enumerate(lines):
        match = ROTATION_PATTERN.match(line)
        if match:
            rotations.append((index, match.group(1), int(match.group(2))))
    if len(rotations) != 1:
        raise config_error("Structure autostart non reconnue", [f"rotation-lines={len(rotations)}"])

    rotation_index, output_name, rotation = rotations[0]
    swayidle_indexes = [index for index, line in enumerate(lines) if re.match(r"^\s*swayidle\s+-w\b", line)]
    if len(swayidle_indexes) > 1:
        raise config_error("Plusieurs blocs swayidle détectés", [f"swayidle-blocks={len(swayidle_indexes)}"])

    sleep = {
        "enabled": False,
        "timeoutSeconds": None,
        "timeoutMinutes": None,
        "resumeRestoresTransform": False,
        "source": "autostart",
    }
    swayidle = None
    if swayidle_indexes:
        swayidle_index = swayidle_indexes[0]
        start = swayidle_index - 1 if swayidle_index > 0 and re.match(r"^\s*pkill\s+swayidle\b", lines[swayidle_index - 1]) else swayidle_index
        end = swayidle_index
        while end + 1 < len(lines) and re.match(r"^\s+", lines[end + 1]):
            end += 1
        block = "\n".join(lines[start : end + 1])
        timeout_match = TIMEOUT_PATTERN.search(block)
        resume_match = RESUME_PATTERN.search(block)
        if not timeout_match or not resume_match:
            raise config_error("Bloc swayidle non reconnu")
        timeout_seconds = int(timeout_match.group(1))
        sleep = {
            "enabled": True,
            "timeoutSeconds": timeout_seconds,
            "timeoutMinutes": timeout_seconds / 60,
            "resumeRestoresTransform": bool(resume_match.group(2)),
            "source": "autostart",
        }
        swayidle = {"start": start, "end": end}
    return {
        "lines": lines,
        "rotationIndex": rotation_index,
        "outputName": output_name,
        "rotation": rotation,
        "sleep": sleep,
        "swayidle": swayidle,
    }


def trim_edge_blank_lines(lines):
    result = list(lines)
    while result and result[0] == "":
        result.pop(0)
    while result and result[-1] == "":
        result.pop()
    return result


def swayidle_block(output_name, rotation, timeout_seconds):
    return [
        "pkill swayidle 2>/dev/null || true",
        "swayidle -w \\",
        f"  timeout {timeout_seconds} 'wlr-randr --output {output_name} --off' \\",
        f"  resume 'wlr-randr --output {output_name} --on --transform {rotation}' &",
    ]


def update_autostart(text, rotation=None, sleep=None):
    parsed = parse_autostart(text)
    next_rotation = parsed["rotation"] if rotation is None else rotation
    if next_rotation not in ALLOWED_ROTATIONS:
        raise HelperError("DISPLAY_ROTATION_INVALID", "Rotation invalide")
    next_sleep = parsed["sleep"] if sleep is None else sleep
    lines = list(parsed["lines"])
    lines[parsed["rotationIndex"]] = f"wlr-randr --output {parsed['outputName']} --transform {next_rotation}"

    without_sleep = list(lines)
    rotation_index = parsed["rotationIndex"]
    if parsed["swayidle"]:
        start = parsed["swayidle"]["start"]
        end = parsed["swayidle"]["end"]
        del without_sleep[start : end + 1]
        if start < rotation_index:
            rotation_index -= end - start + 1

    next_lines = without_sleep[: rotation_index + 1]
    if next_sleep["enabled"]:
        timeout_seconds = next_sleep["timeoutSeconds"]
        if not isinstance(timeout_seconds, int) or timeout_seconds <= 0:
            raise HelperError("DISPLAY_SLEEP_INVALID", "Durée de veille invalide")
        next_lines.append("")
        next_lines.extend(swayidle_block(parsed["outputName"], next_rotation, timeout_seconds))
    suffix = trim_edge_blank_lines(without_sleep[rotation_index + 1 :])
    if suffix:
        next_lines.append("")
        next_lines.extend(suffix)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(next_lines)) + "\n"


def touch_config(rotation):
    if rotation not in TOUCH_MATRICES:
        raise HelperError("DISPLAY_ROTATION_INVALID", "Rotation tactile invalide")
    return "\n".join([
        TOUCH_BLOCK_START,
        "  <libinput>",
        f'    <device category="{TOUCH_DEVICE_CATEGORY}">',
        f"      <calibrationMatrix>{TOUCH_MATRICES[rotation]}</calibrationMatrix>",
        "    </device>",
        "  </libinput>",
        TOUCH_BLOCK_END,
    ])


def update_rc_xml(text, rotation):
    xml = str(text).replace("\r\n", "\n")
    block = touch_config(rotation)
    if TOUCH_BLOCK_START in xml and TOUCH_BLOCK_END in xml:
        updated = re.sub(re.escape(TOUCH_BLOCK_START) + r"[\s\S]*?" + re.escape(TOUCH_BLOCK_END), block, xml, count=1)
    else:
        if "</labwc_config>" not in xml:
            raise config_error("Structure rc.xml non reconnue")
        updated = xml.replace("</labwc_config>", f"{block}\n</labwc_config>", 1)
    return LEGACY_GOODIX_TOUCH_BLOCK.sub("", updated)


def write_atomic(path, content):
    original = path.stat()
    descriptor, temp_name = tempfile.mkstemp(prefix=".mlc-displayctl-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temp_name, stat.S_IMODE(original.st_mode))
        chown = getattr(os, "chown", None)
        if chown:
            chown(temp_name, original.st_uid, original.st_gid)
        os.replace(temp_name, path)
    except Exception:
        try:
            os.unlink(temp_name)
        except FileNotFoundError:
            pass
        raise


def status_from_parsed(parsed):
    return {
        "ok": True,
        "display": {
            "outputName": parsed["outputName"],
            "detectedOutputs": [parsed["outputName"]],
            "rotation": parsed["rotation"],
            "rotationSource": "autostart",
            "touch": {
                "alignedWithRotation": True,
                "targetDevice": TOUCH_DEVICE_CATEGORY,
                "source": "labwc-rc.xml",
            },
            "sleep": parsed["sleep"],
        },
        "warnings": [],
    }


def load_config(autostart_path):
    try:
        return parse_autostart(autostart_path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise HelperError("DISPLAY_CONFIG_NOT_READY", "Fichier autostart kiosk introuvable") from error


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ALLOWED_ACTIONS:
        raise HelperError("DISPLAY_ACTION_FORBIDDEN", "Action Display Manager interdite")
    action = sys.argv[1]
    payload = read_payload()
    autostart_path, rc_xml_path = selected_paths()
    parsed = load_config(autostart_path)

    if action == "status":
        return status_from_parsed(parsed)
    if action == "set-rotation":
        rotation = payload.get("rotation")
        if isinstance(rotation, bool) or rotation not in ALLOWED_ROTATIONS:
            raise HelperError("DISPLAY_ROTATION_INVALID", "Rotation invalide")
        try:
            rc_xml_text = rc_xml_path.read_text(encoding="utf-8")
        except FileNotFoundError as error:
            raise HelperError("DISPLAY_CONFIG_INVALID", "Fichier rc.xml kiosk introuvable") from error
        next_autostart = update_autostart(autostart_path.read_text(encoding="utf-8"), rotation=rotation)
        next_rc_xml = update_rc_xml(rc_xml_text, rotation)
        original_autostart = autostart_path.read_text(encoding="utf-8")
        try:
            write_atomic(autostart_path, next_autostart)
            write_atomic(rc_xml_path, next_rc_xml)
        except Exception:
            if autostart_path.read_text(encoding="utf-8") != original_autostart:
                write_atomic(autostart_path, original_autostart)
            raise
        result = status_from_parsed(parse_autostart(next_autostart))
    else:
        enabled = payload.get("enabled")
        timeout_minutes = payload.get("timeoutMinutes")
        if not isinstance(enabled, bool):
            raise HelperError("DISPLAY_SLEEP_INVALID", "enabled requis")
        if enabled and (isinstance(timeout_minutes, bool) or timeout_minutes not in ALLOWED_SLEEP_MINUTES):
            raise HelperError("DISPLAY_SLEEP_INVALID", "Durée de veille invalide")
        sleep = {"enabled": enabled, "timeoutSeconds": timeout_minutes * 60 if enabled else None}
        next_autostart = update_autostart(autostart_path.read_text(encoding="utf-8"), sleep=sleep)
        write_atomic(autostart_path, next_autostart)
        result = status_from_parsed(parse_autostart(next_autostart))

    result["applied"] = False
    result["requiresKioskRestart"] = True
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except HelperError as error:
        print(json.dumps({"ok": False, "error": {"code": error.code, "message": str(error), "details": error.details}}, ensure_ascii=False))
        sys.exit(1)
    except OSError as error:
        print(json.dumps({"ok": False, "error": {"code": "DISPLAY_HELPER_FAILED", "message": str(error), "details": []}}, ensure_ascii=False))
        sys.exit(1)
