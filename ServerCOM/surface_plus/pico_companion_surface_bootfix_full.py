#!/usr/bin/env python3
# pico_companion_surface_bootfix_full.py
#
# Runtime complet :
# - handshake Pico robuste avant connexion Companion
# - retry HELLO? si config incomplète
# - correction ligne tronquée "FG:" -> "CFG:"
# - mapping chargé depuis ~/.pico_companion_gui.json
# - auto mapping fallback ENC / BTN / JOY si mapping absent
# - envoi KEY-PRESS / KEY-ROTATE vers Companion
# - retour RGB KEY-STATE -> Pico : RGB:<key>:<r>:<g>:<b>
# - recreate surface si Device not found
# - AUTO port Pico

import glob
import json
import os
import socket
import threading
import time

import serial
from serial.tools import list_ports


CONFIG_PATH = os.path.expanduser(
    os.environ.get("PICO_COMPANION_CONFIG", "~/.pico_companion_gui.json")
)

DEFAULT_BAUD = 115200
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 16622

DEFAULT_DEVICE_ID = "pico2"
DEFAULT_PRODUCT_NAME = "PTZ_RGB"
DEFAULT_SERIAL = "ptz_rgb"

DEVICE_ID = DEFAULT_DEVICE_ID
PRODUCT_NAME = DEFAULT_PRODUCT_NAME
SERIAL_ID = DEFAULT_SERIAL

sock = None
sat_connected = False
ser = None

cfg = {}
mapping = {}
current_joy_key = None
last_surface_create_attempt = 0


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# ---------------------------------------------------------------------------
# PROFIL
# ---------------------------------------------------------------------------

def load_profile():
    global DEVICE_ID, PRODUCT_NAME, SERIAL_ID, mapping

    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            state = json.load(f)
        log(f"Profil chargé: {CONFIG_PATH}")
    except Exception as e:
        log(f"Profil absent ou illisible: {CONFIG_PATH} ({e})")
        state = {}

    DEVICE_ID = state.get("device_id", DEFAULT_DEVICE_ID)
    PRODUCT_NAME = state.get("product_name", DEFAULT_PRODUCT_NAME)
    SERIAL_ID = state.get("serial", DEFAULT_SERIAL)

    mapping = state.get("mapping", {})

    host = state.get("host", DEFAULT_HOST)
    port = int(state.get("sat_port", DEFAULT_PORT))
    pico_port = state.get("port", state.get("pico_port", "AUTO"))

    log(f"Companion target: {host}:{port}")
    log(f"Device ID: {DEVICE_ID}")
    log(f"Product Name: {PRODUCT_NAME}")
    log(f"Serial: {SERIAL_ID}")
    log(f"Pico port profil: {pico_port}")
    log(f"Mapping profil: {len(mapping)} assignations")

    return host, port, pico_port


# ---------------------------------------------------------------------------
# PICO USB
# ---------------------------------------------------------------------------

def detect_pico_port(preferred="AUTO"):
    preferred = (preferred or "AUTO").strip()

    if preferred.upper() != "AUTO":
        if preferred.upper().startswith("COM"):
            return preferred
        if os.path.exists(preferred):
            return preferred

    for pattern in ("/dev/ttyACM*", "/dev/ttyUSB*"):
        found = sorted(glob.glob(pattern))
        if found:
            return found[0]

    ports = list(list_ports.comports())
    for p in ports:
        desc = (p.description or "").lower()
        hwid = (p.hwid or "").lower()
        manu = (getattr(p, "manufacturer", "") or "").lower()
        dev = (p.device or "").lower()

        if (
            "pico" in desc
            or "rp2" in desc
            or "raspberry pi" in manu
            or "usb serial" in desc
            or "2e8a" in hwid
            or "acm" in dev
        ):
            return p.device

    return ports[0].device if ports else None


def open_pico(preferred="AUTO"):
    global ser

    while True:
        port = detect_pico_port(preferred)

        if not port:
            log("Aucun Pico détecté, nouvel essai dans 2s")
            time.sleep(2)
            continue

        try:
            log(f"Connexion Pico USB sur {port}")
            ser = serial.Serial(port, DEFAULT_BAUD, timeout=0.2)

            # Laisse le temps au Pico de redémarrer/stabiliser l'USB.
            time.sleep(2)

            if pico_handshake():
                return True

            log("Handshake Pico invalide, fermeture port puis retry")
            try:
                ser.close()
            except Exception:
                pass
            ser = None

        except Exception as e:
            log(f"Erreur ouverture Pico {port}: {e}")
            try:
                if ser:
                    ser.close()
            except Exception:
                pass
            ser = None

        time.sleep(2)


def request_hello():
    if not ser:
        return False

    try:
        ser.write(b"HELLO?\n")
        ser.flush()
        log("PC > HELLO?")
        return True
    except Exception as e:
        log(f"Erreur HELLO?: {e}")
        return False


def pico_handshake():
    global cfg, mapping

    cfg = {}

    for attempt in range(1, 6):
        try:
            ser.reset_input_buffer()
        except Exception:
            pass

        log(f"HELLO tentative {attempt}/5")
        request_hello()

        start = time.time()
        got_ready = False

        while time.time() - start < 4:
            line = ser.readline().decode(errors="ignore").strip()

            if not line:
                continue

            log(f"PICO: {line}")

            # Boot USB parfois tronqué : "FG:" au lieu de "CFG:"
            if line.startswith("FG:"):
                line = "C" + line

            if line.startswith("HELLO:"):
                cfg["HELLO"] = line[6:]

            elif line.startswith("CFG:"):
                payload = line[4:]
                if "=" in payload:
                    k, v = payload.split("=", 1)
                    cfg[k] = v

            elif line == "READY":
                got_ready = True
                break

            else:
                # Événement arrivé pendant handshake : ignoré.
                pass

        total = int(cfg.get("KEYS_TOTAL", 0) or 0)
        per_row = int(cfg.get("KEYS_PER_ROW", 0) or 0)

        if got_ready and total > 0 and per_row > 0:
            log(f"Config Pico OK: {total} touches, {per_row} par ligne")

            if not mapping:
                mapping = default_mapping_from_cfg(cfg)
                log(f"Mapping auto depuis CFG: {len(mapping)} assignations")
            else:
                log(f"Mapping conservé depuis profil: {len(mapping)} assignations")

            return True

        log(f"Config incomplète après tentative {attempt}: total={total}, per_row={per_row}, ready={got_ready}")
        time.sleep(1)

    log("Handshake Pico échoué")
    return False


# ---------------------------------------------------------------------------
# MAPPING
# ---------------------------------------------------------------------------

def extract_key(text):
    pos = text.find("KEY")
    if pos < 0:
        return None

    pos += 3
    digits = ""

    while pos < len(text) and text[pos].isdigit():
        digits += text[pos]
        pos += 1

    return int(digits) if digits else None


def default_mapping_from_cfg(config):
    out = {}

    for name, val in config.items():
        if name.startswith("ENC") and "KEY" in val:
            key = extract_key(val)
            if key is not None:
                if "ROTATE" in val:
                    out[f"{name}:RIGHT"] = {"key": key, "type": "rotate", "direction": 1}
                    out[f"{name}:LEFT"] = {"key": key, "type": "rotate", "direction": -1}
                if "SW" in val:
                    out[f"{name}:SW_DOWN"] = {"key": key, "type": "press", "pressed": True}
                    out[f"{name}:SW_UP"] = {"key": key, "type": "press", "pressed": False}

        elif name.startswith("BTN") and "KEY" in val:
            key = extract_key(val)
            if key is not None:
                out[f"{name}:DOWN"] = {"key": key, "type": "press", "pressed": True}
                out[f"{name}:UP"] = {"key": key, "type": "press", "pressed": False}

        elif name.startswith("JOY_") and val.startswith("KEY"):
            key = extract_key(val)
            if key is not None:
                action = name[4:]
                if action == "SW":
                    out["JOY:SW_DOWN"] = {"key": key, "type": "press", "pressed": True}
                    out["JOY:SW_UP"] = {"key": key, "type": "press", "pressed": False}
                else:
                    out[f"JOY:{action}"] = {"key": key, "type": "press", "pressed": True}

    return out


# ---------------------------------------------------------------------------
# COMPANION SATELLITE
# ---------------------------------------------------------------------------

def sat_send(msg):
    global sat_connected

    if not sock:
        return False

    try:
        log(f"SAT > {msg}")
        sock.sendall((msg + "\n").encode())
        return True

    except Exception as e:
        log(f"SAT send erreur: {e}")
        sat_connected = False
        return False


def parse_sat_line(line):
    parts = line.split()
    if not parts:
        return None, {}

    cmd = parts[0]
    args = {}

    for token in parts[1:]:
        if "=" not in token:
            continue

        k, v = token.split("=", 1)

        if len(v) >= 2 and v[0] == '"' and v[-1] == '"':
            v = v[1:-1]

        args[k] = v

    return cmd, args


def hex_to_rgb(color):
    if not color:
        return None

    color = color.strip()
    if color.startswith("#"):
        color = color[1:]

    if len(color) != 6:
        return None

    try:
        return int(color[0:2], 16), int(color[2:4], 16), int(color[4:6], 16)
    except Exception:
        return None


def pico_send(msg):
    if not ser:
        log(f"PICO send impossible: {msg}")
        return False

    try:
        log(f"PC > {msg}")
        ser.write((msg + "\n").encode())
        ser.flush()
        return True
    except Exception as e:
        log(f"Erreur envoi Pico: {e}")
        return False


def forward_key_color_to_pico(key, color):
    rgb = hex_to_rgb(color)
    if rgb is None:
        return False

    r, g, b = rgb
    return pico_send(f"RGB:{int(key)}:{r}:{g}:{b}")


def handle_sat_line(line):
    cmd, args = parse_sat_line(line)

    if cmd == "PING":
        payload = line[5:] if line.startswith("PING ") else ""
        sat_send("PONG " + payload)
        return

    if "Device not found" in line:
        safe_recreate_surface("Companion a répondu Device not found")
        return

    if cmd == "KEY-STATE":
        if args.get("DEVICEID") not in (None, DEVICE_ID):
            return

        key = args.get("KEY")
        color = args.get("COLOR")

        if key is not None and color:
            forward_key_color_to_pico(key, color)


def sat_reader():
    global sat_connected

    buffer = b""

    while sat_connected:
        try:
            data = sock.recv(4096)

            if not data:
                log("Companion Satellite déconnecté")
                sat_connected = False
                break

            buffer += data

            while b"\n" in buffer:
                raw, buffer = buffer.split(b"\n", 1)
                line = raw.decode(errors="ignore").strip()

                if line:
                    log(f"SAT < {line}")
                    handle_sat_line(line)

        except Exception as e:
            log(f"SAT reader stop: {e}")
            sat_connected = False
            break


def ping_loop():
    while sat_connected:
        sat_send(f"PING {DEVICE_ID}")
        time.sleep(2)


def connect_satellite(host, port):
    global sock, sat_connected

    while True:
        try:
            log(f"Connexion Companion Satellite {host}:{port}")
            sock = socket.create_connection((host, port), timeout=5)
            sock.settimeout(None)
            sat_connected = True

            threading.Thread(target=sat_reader, daemon=True).start()
            threading.Thread(target=ping_loop, daemon=True).start()

            # Laisse le temps à Companion de finir BEGIN/CAPS.
            time.sleep(1)

            safe_recreate_surface("connexion Companion")
            return True

        except Exception as e:
            log(f"Companion absent: {e}")
            sat_connected = False
            sock = None
            time.sleep(2)


def create_surface():
    total = int(cfg.get("KEYS_TOTAL", 0) or 0)
    per_row = int(cfg.get("KEYS_PER_ROW", 0) or 0)

    if total <= 0 or per_row <= 0:
        log(f"Surface non créée: config Pico invalide total={total}, per_row={per_row}")
        return False

    if not sat_connected:
        log("Surface non créée: Companion non connecté")
        return False

    sat_send(f"REMOVE-DEVICE DEVICEID={DEVICE_ID}")
    time.sleep(0.3)

    sat_send(
        f'ADD-DEVICE DEVICEID={DEVICE_ID} '
        f'PRODUCT_NAME="{PRODUCT_NAME}" '
        f'SERIAL="{SERIAL_ID}" '
        f'SERIAL_IS_UNIQUE=false '
        f'BRIGHTNESS=false '
        f'KEYS_TOTAL={total} '
        f'KEYS_PER_ROW={per_row} '
        f'BITMAPS=0 '
        f'COLORS=hex '
        f'TEXT=false'
    )

    log(f"Surface créée: {total} touches, {per_row} par ligne")
    return True


def safe_recreate_surface(reason=""):
    global last_surface_create_attempt

    now = time.time()
    if now - last_surface_create_attempt < 2:
        return False

    last_surface_create_attempt = now

    if reason:
        log(f"Recréation surface demandée: {reason}")
    else:
        log("Recréation surface demandée")

    return create_surface()


def key_press(key, pressed):
    sat_send(
        f'KEY-PRESS DEVICEID={DEVICE_ID} '
        f'KEY={int(key)} '
        f'PRESSED={"true" if pressed else "false"}'
    )


def key_rotate(key, direction):
    sat_send(
        f'KEY-ROTATE DEVICEID={DEVICE_ID} '
        f'KEY={int(key)} '
        f'DIRECTION={int(direction)}'
    )


# ---------------------------------------------------------------------------
# DISPATCH PICO -> COMPANION
# ---------------------------------------------------------------------------

def dispatch_event(line):
    global current_joy_key

    parts = line.split(":")
    if len(parts) < 2:
        return

    event = parts[0] + ":" + parts[1]

    if event == "JOY:CENTER" and current_joy_key is not None:
        key_press(current_joy_key, False)
        current_joy_key = None
        return

    m = mapping.get(event)

    if not m:
        log(f"Événement sans mapping: {event}")
        return

    key = int(m["key"])
    typ = m.get("type", "press")

    if typ == "rotate":
        key_rotate(key, int(m.get("direction", 1)))
        return

    pressed = bool(m.get("pressed", True))
    key_press(key, pressed)

    if event.startswith("JOY:") and event not in ("JOY:SW_DOWN", "JOY:SW_UP") and pressed:
        if current_joy_key is not None and current_joy_key != key:
            key_press(current_joy_key, False)

        current_joy_key = key


# ---------------------------------------------------------------------------
# MAIN
# ---------------------------------------------------------------------------

def main_loop():
    global ser

    host, port, pico_port = load_profile()

    # Important : config Pico valide AVANT création Companion.
    open_pico(pico_port)

    # Companion ensuite.
    connect_satellite(host, port)

    log("Runtime prêt: Pico USB -> Companion Satellite")

    while True:
        if not sat_connected:
            connect_satellite(host, port)

        try:
            line = ser.readline().decode(errors="ignore").strip()

            if line:
                # Ignore les annonces Pico reçues hors handshake.
                if line.startswith("HELLO:") or line.startswith("CFG:") or line == "READY":
                    log(f"PICO CFG ignored: {line}")
                    continue

                log(f"PICO: {line}")
                dispatch_event(line)

        except serial.SerialException as e:
            log(f"Pico USB perdu: {e}")

            try:
                ser.close()
            except Exception:
                pass

            ser = None
            time.sleep(1)

            open_pico(pico_port)
            safe_recreate_surface("reconnexion Pico")

        except Exception as e:
            log(f"Erreur runtime: {e}")
            time.sleep(0.5)

        time.sleep(0.01)


if __name__ == "__main__":
    try:
        main_loop()
    except KeyboardInterrupt:
        log("Arrêt demandé")
