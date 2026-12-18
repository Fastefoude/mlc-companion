const WebSocket = require("ws");
const { getCompanionViewportKeys } = require("../project/projectUtils");
const {
  parseSatLine,
  normalizeHexColor,
  getKeyStateKey,
  findPageIdBySyncColor,
} = require("./protocol");

function quote(value) {
  return JSON.stringify(String(value));
}

function appendSatelliteChunk(buffer, chunk, maxBytes = 2 * 1024 * 1024) {
  const normalized = `${buffer}${chunk}`.split(String.fromCharCode(13)).join("");
  const parts = normalized.split("\n");
  const rest = parts.pop();
  if (
    Buffer.byteLength(rest, "utf8") > maxBytes ||
    parts.some((line) => Buffer.byteLength(line, "utf8") > maxBytes)
  ) {
    throw new Error(`buffer Satellite dépasse ${maxBytes} octets`);
  }
  return { lines: parts, rest };
}

function redactSatelliteLine(line) {
  return String(line).replace(/\bBITMAP=(?:"[^"]*"|\S+)/g, 'BITMAP="[redacted]"');
}

function buildAddDeviceCommand({
  deviceId,
  keysTotal,
  keysPerRow,
  graphicsEnabled,
}) {
  const parts = [
    "ADD-DEVICE",
    `DEVICEID=${quote(deviceId)}`,
    'PRODUCT_NAME="SalleController"',
    `KEYS_TOTAL=${keysTotal}`,
    `KEYS_PER_ROW=${keysPerRow}`,
    "COLORS=hex",
    "TEXT=true",
  ];
  if (graphicsEnabled) {
    parts.push("BITMAPS=150", 'BITMAP_FORMAT="webp"');
  }
  return `${parts.join(" ")}\n`;
}

function createKeyStateFromArgs(args, viewportKeys) {
  const keyIndex = Number(args.KEY ?? 0);
  const bitmapAllowed = viewportKeys.has(keyIndex);
  const bitmapDataUrl =
    bitmapAllowed && /^data:image\/webp;base64,/.test(args.BITMAP || "")
      ? args.BITMAP
      : null;

  return {
    keyIndex,
    color: args.COLOR || null,
    textColor: args.TEXTCOLOR || null,
    textBase64: args.TEXT || null,
    pressed: args.PRESSED === "1" || args.PRESSED === "true",
    bitmapDataUrl,
    bitmapFormat: bitmapDataUrl ? "webp" : null,
    bitmapFresh: bitmapDataUrl !== null,
  };
}

function createSatelliteClient({
  satelliteUrl,
  deviceId,
  debug,
  state,
  getSurfaceConfig,
  getAllPages,
  onKeyState,
  onStatus,
  onLog,
  onSyncNavigate,
}) {
  let satellite = null;
  let satBuffer = "";
  let pingInterval = null;
  let reconnectTimer = null;
  let stopped = false;

  function setStatus(patch) {
    state.satelliteStatus = {
      ...state.satelliteStatus,
      ...patch,
      lastChange: Date.now(),
    };
    onStatus?.(state.satelliteStatus);
  }

  function send(line) {
    if (!satellite || satellite.readyState !== WebSocket.OPEN) return false;
    satellite.send(line);
    if (debug) onLog?.(`SEND: ${line.trim()}`);
    return true;
  }

  function registerDevice() {
    const { cols } = getSurfaceConfig(state.project);
    const viewportKeys = getCompanionViewportKeys(state.project);
    return send(
      buildAddDeviceCommand({
        deviceId,
        keysTotal: state.keysTotal,
        keysPerRow: cols,
        graphicsEnabled: viewportKeys.size > 0,
      })
    );
  }

  function connect() {
    if (stopped) return;
    console.log("[SAT] Connexion à", satelliteUrl);
    satBuffer = "";
    satellite = new WebSocket(satelliteUrl);

    satellite.on("open", () => {
      if (stopped) {
        satellite.close();
        return;
      }
      setStatus({ connected: true, lastError: null });
      console.log("[SAT] Connecté");
      onLog?.(`Connecté à Satellite: ${satelliteUrl}`);
      registerDevice();

      if (pingInterval) clearInterval(pingInterval);
      pingInterval = setInterval(() => send("PING client\n"), 2000);
    });

    satellite.on("message", (data) => {
      let parsedChunk;
      try {
        parsedChunk = appendSatelliteChunk(satBuffer, data.toString());
      } catch (error) {
        satBuffer = "";
        setStatus({ connected: false, lastError: error.message });
        satellite.close(1009, "Satellite message too large");
        return;
      }
      const { lines } = parsedChunk;
      satBuffer = parsedChunk.rest;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          handleLine(line);
        } catch (error) {
          console.warn("[SAT] Message invalide:", error.message);
        }
      }
    });

    satellite.on("close", () => {
      setStatus({ connected: false });
      for (const keyState of state.lastKeyStates.values()) {
        keyState.bitmapFresh = false;
      }
      if (pingInterval) {
        clearInterval(pingInterval);
        pingInterval = null;
      }
      if (stopped) return;

      console.log("[SAT] Déconnecté");
      onLog?.("Satellite déconnecté");
      reconnectTimer = setTimeout(connect, 3000);
    });

    satellite.on("error", (err) => {
      setStatus({ connected: false, lastError: err?.message || String(err) });
      if (!stopped) console.error("[SAT] Erreur:", err?.message || err);
    });
  }

  function handleLine(line) {
    if (debug) onLog?.(`RECV: ${redactSatelliteLine(line)}`);

    if (line.startsWith("PING ")) {
      send(`PONG ${line.substring(5)}\n`);
      return;
    }

    const parsed = parseSatLine(line);
    if (!parsed || parsed.cmd !== "KEY-STATE") return;

    const keyState = createKeyStateFromArgs(
      parsed.args,
      getCompanionViewportKeys(state.project)
    );
    const { keyIndex, color } = keyState;

    state.lastKeyStates.set(keyIndex, keyState);
    onKeyState?.(keyState);

    const syncKey = getKeyStateKey(state.project);
    if (syncKey === null || keyIndex !== syncKey) return;

    const normalized = normalizeHexColor(color);
    if (!normalized || normalized === state.lastSyncColor) return;
    state.lastSyncColor = normalized;

    const targetPageId = findPageIdBySyncColor(
      state.project,
      normalized,
      getAllPages
    );
    if (targetPageId && targetPageId !== state.lastSyncPageId) {
      state.lastSyncPageId = targetPageId;
      console.log(
        `[SYNC] keyStateKey=${syncKey} color=${normalized} -> navigate page=${targetPageId}`
      );
      onSyncNavigate?.({
        pageId: targetPageId,
        color: normalized,
        viaKey: syncKey,
      });
    }
  }

  function refreshDevice() {
    state.lastKeyStates.clear();
    state.lastSyncColor = null;
    state.lastSyncPageId = null;
    if (!satellite || satellite.readyState !== WebSocket.OPEN) return false;
    send(`REMOVE-DEVICE DEVICEID=${quote(deviceId)}\n`);
    return registerDevice();
  }

  function sendKeyPress(keyIndex, pressed) {
    return send(
      `KEY-PRESS DEVICEID=${quote(deviceId)} KEY=${keyIndex} PRESSED=${
        pressed ? "true" : "false"
      }\n`
    );
  }

  function stop() {
    stopped = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (pingInterval) clearInterval(pingInterval);
    reconnectTimer = null;
    pingInterval = null;

    if (satellite?.readyState === WebSocket.OPEN) {
      satellite.send(`REMOVE-DEVICE DEVICEID=${quote(deviceId)}\n`, () => {
        satellite.close();
      });
    } else {
      satellite?.close();
    }
  }

  return {
    connect,
    refreshDevice,
    stop,
    sendKeyPressTrue: (k) => sendKeyPress(k, true),
    sendKeyPressFalse: (k) => sendKeyPress(k, false),
  };
}

module.exports = {
  appendSatelliteChunk,
  buildAddDeviceCommand,
  createKeyStateFromArgs,
  createSatelliteClient,
  redactSatelliteLine,
};
