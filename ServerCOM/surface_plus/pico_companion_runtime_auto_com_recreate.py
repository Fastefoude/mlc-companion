#!/usr/bin/env python3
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
DEFAULT_DEVICE_ID = "FastSurfaceControle"
DEFAULT_PRODUCT_NAME = "Fastefoude Control Surface"
DEFAULT_SERIAL = "fastefouderuntime:surface"

DEVICE_ID = DEFAULT_DEVICE_ID
PRODUCT_NAME = DEFAULT_PRODUCT_NAME
SERIAL = DEFAULT_SERIAL

sock = None
sat_connected = False
serial_obj = None
current_joy_key = None
cfg = {}
mapping = {}
last_surface_create_attempt = 0


def log(msg):
    ts = time.strftime("%H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


def load_profile():
    global mapping, DEVICE_ID, PRODUCT_NAME, SERIAL
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            state = json.load(f)
    except Exception as e:
        log(f"Profil absent ou illisible: {CONFIG_PATH} ({e})")
        state = {}

    mapping = state.get("mapping", {})
    DEVICE_ID = state.get("device_id", DEFAULT_DEVICE_ID)
    PRODUCT_NAME = state.get("product_name", DEFAULT_PRODUCT_NAME)
    SERIAL = state.get("serial", DEFAULT_SERIAL)
    host = state.get("host", DEFAULT_HOST)
    port = int(state.get("sat_port", DEFAULT_PORT))
    pico_port = state.get("pico_port", "")
    return host, port, pico_port


def detect_pico_port(preferred=""):
    if preferred and os.path.exists(preferred):
        return preferred

    # Priorité aux USB CDC habituels Pico sur Linux/Raspberry Pi
    for pattern in ("/dev/ttyACM*", "/dev/ttyUSB*"):
        found = sorted(glob.glob(pattern))
        if found:
            return found[0]

    # Fallback multi-plateforme
    ports = list(list_ports.comports())
    for p in ports:
        desc = (p.description or "").lower()
        dev = (p.device or "").lower()
        if "pico" in desc or "usb" in desc or "acm" in dev:
            return p.device
    return ports[0].device if ports else None


def open_pico(preferred=""):
    global serial_obj
    while True:
        port = detect_pico_port(preferred)
        if not port:
            log("Aucun port Pico détecté, nouvel essai dans 2s")
            time.sleep(2)
            continue
        try:
            log(f"Connexion Pico USB sur {port}")
            serial_obj = serial.Serial(port, DEFAULT_BAUD, timeout=0.1)
            time.sleep(1.2)
            request_hello()
            read_pico_config(timeout=4)
            return serial_obj
        except Exception as e:
            log(f"Erreur ouverture Pico {port}: {e}")
            try:
                if serial_obj:
                    serial_obj.close()
            except Exception:
                pass
            serial_obj = None
            time.sleep(2)


def request_hello():
    if serial_obj:
        serial_obj.write(b"HELLO?\n")
        serial_obj.flush()
        log("PC > HELLO?")


def read_pico_config(timeout=4):
    global cfg, mapping
    cfg = {}
    start = time.time()
    got_ready = False

    while time.time() - start < timeout:
        line = serial_obj.readline().decode(errors="ignore").strip()
        if not line:
            continue
        log(f"PICO: {line}")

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
            # ligne d'événement arrivée trop tôt : on l'ignore pendant le handshake
            pass

    if not got_ready:
        log("Config Pico non reçue complètement. Nouvelle demande au prochain reconnect si nécessaire.")
        return False

    total = int(cfg.get("KEYS_TOTAL", 0) or 0)
    per_row = int(cfg.get("KEYS_PER_ROW", 0) or 0)
    log(f"Config Pico OK: {total} touches, {per_row} par ligne")

    # Si aucun mapping n'a été sauvegardé, utilise la config Pico par défaut.
    if not mapping:
        mapping = default_mapping_from_cfg(cfg)
        log("Aucun mapping sauvegardé: mapping par défaut généré depuis CFG")
    else:
        log(f"Mapping chargé: {len(mapping)} assignations")
    return True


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


def sat_send(msg):
    global sat_connected
    try:
        if not sock:
            return False
        log(f"SAT > {msg}")
        sock.sendall((msg + "\n").encode())
        return True
    except Exception as e:
        log(f"Erreur SAT send: {e}")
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
    if not serial_obj:
        log(f"PICO send impossible, Pico non connecté: {msg}")
        return False
    try:
        serial_obj.write((msg + "\n").encode())
        serial_obj.flush()
        log(f"PC > {msg}")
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

    # Si Companion répond que le device n'existe pas, on recrée la surface.
    # Ça évite de devoir faire un restart systemd manuel après un mauvais ordre de démarrage.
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
                sat_connected = False
                break
            buffer += data
            while b"\n" in buffer:
                line, buffer = buffer.split(b"\n", 1)
                line = line.decode(errors="ignore").strip()
                if not line:
                    continue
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
            time.sleep(0.5)
            safe_recreate_surface("reconnexion Pico")
            return
        except Exception as e:
            log(f"Companion absent: {e}")
            time.sleep(2)


def create_surface():
    total = int(cfg.get("KEYS_TOTAL", 0) or 0)
    per_row = int(cfg.get("KEYS_PER_ROW", 0) or 0)
    if total <= 0 or per_row <= 0:
        log("Surface non créée: config Pico invalide")
        return False
    if not sat_connected:
        log("Surface non créée: Companion non connecté")
        return False

    sat_send(f'REMOVE-DEVICE DEVICEID={DEVICE_ID}')
    time.sleep(0.2)
    sat_send(
        f'ADD-DEVICE DEVICEID={DEVICE_ID} '
        f'PRODUCT_NAME="{PRODUCT_NAME}" '
        f'SERIAL="{SERIAL}" '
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
    """Recrée la surface Companion avec anti-spam.

    Utilisé quand Companion répond "Device not found" ou après une reconnexion.
    """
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
        return

    key = int(m["key"])
    typ = m.get("type", "press")
    if typ == "rotate":
        key_rotate(key, int(m.get("direction", 1)))
    else:
        pressed = bool(m.get("pressed", True))
        key_press(key, pressed)
        if event.startswith("JOY:") and event not in ("JOY:SW_DOWN", "JOY:SW_UP") and pressed:
            if current_joy_key is not None and current_joy_key != key:
                key_press(current_joy_key, False)
            current_joy_key = key


def main_loop():
    global serial_obj
    host, port, preferred_pico_port = load_profile()
    open_pico(preferred_pico_port)
    connect_satellite(host, port)
    safe_recreate_surface("démarrage runtime")
    log("Runtime prêt: Pico USB -> Companion Satellite")

    while True:
        if not sat_connected:
            connect_satellite(host, port)
        try:
            line = serial_obj.readline().decode(errors="ignore").strip()
            if line:
                log(f"PICO: {line}")
                if line.startswith("HELLO:") or line.startswith("CFG:") or line == "READY":
                    # Ignore les annonces en cours de runtime
                    continue
                dispatch_event(line)
        except serial.SerialException as e:
            log(f"Pico USB perdu: {e}")
            try:
                serial_obj.close()
            except Exception:
                pass
            serial_obj = None
            time.sleep(1)
            open_pico(preferred_pico_port)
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
