const WebSocket = require("ws");
const { extractToken } = require("../../tools/auth/lib/middleware");
const { isLoopbackAddress } = require("../server/kiosk-access");

function buildStateMessage(deviceId, keyState) {
  return {
    type: "state",
    version: 1,
    deviceId,
    key: keyState.keyIndex,
    color: keyState.color ?? null,
    textColor: keyState.textColor ?? null,
    textBase64: keyState.textBase64 ?? null,
    pressed: keyState.pressed === true,
    bitmapDataUrl: keyState.bitmapDataUrl ?? null,
    bitmapFormat: keyState.bitmapFormat ?? null,
    bitmapFresh: keyState.bitmapFresh === true,
  };
}

function buildSatelliteStatusMessage(status) {
  return {
    type: "sat-status",
    connected: status?.connected === true,
    lastError: status?.lastError ?? null,
    lastChange: status?.lastChange ?? null,
  };
}

function canSendWithoutBackpressure(ws) {
  return Number(ws?.bufferedAmount || 0) <= 1024 * 1024;
}

function sendJsonIfWritable(ws, obj) {
  if (ws?.readyState !== WebSocket.OPEN || !canSendWithoutBackpressure(ws)) return false;
  ws.send(JSON.stringify(obj));
  return true;
}

function createClientHub({
  server,
  path = "/ws",
  debug,
  deviceId,
  state,
  onPress,
  onRelease,
  validateToken = null,
  allowLoopbackWithoutToken = false,
}) {
  const wss = new WebSocket.Server({
    noServer: true,
    maxPayload: 64 * 1024,
    verifyClient: (info, done) => {
      if (allowLoopbackWithoutToken && isLoopbackAddress(info.req.socket.remoteAddress)) {
        return done(true);
      }
      if (!validateToken) return done(true);
      const token = extractToken(info.req);
      if (!token) return done(false, 401, "Authentification requise");
      Promise.resolve(validateToken(token))
        .then((result) => done(result?.valid === true, result?.valid ? undefined : 401, "Session invalide"))
        .catch(() => done(false, 503, "Service d'authentification indisponible"));
    },
  });
  const clients = new Set();
  const upgradeHandler = (request, socket, head) => {
    if (new URL(request.url, "http://servercom.local").pathname !== path) return;
    wss.handleUpgrade(request, socket, head, (client) => wss.emit("connection", client, request));
  };
  server.on("upgrade", upgradeHandler);

  function broadcast(obj) {
    for (const ws of clients) {
      sendJsonIfWritable(ws, obj);
    }
  }

  function broadcastState(keyState) {
    broadcast(buildStateMessage(deviceId, keyState));
  }

  wss.on("connection", (ws) => {
    if (debug) console.log("[CLIENT] Nouveau client");
    clients.add(ws);

    sendJsonIfWritable(ws, buildSatelliteStatusMessage(state.satelliteStatus));

    console.log(
      "[CLIENT] Rejeu initial des états :",
      state.lastKeyStates.size,
      "touches"
    );
    for (const [keyIndex, keyState] of state.lastKeyStates.entries()) {
      if (!sendJsonIfWritable(ws, buildStateMessage(deviceId, { ...keyState, keyIndex }))) break;
    }

    const keyStateKey = 0;
    const s0 = state.lastKeyStates.get(keyStateKey);
    if (s0?.color) {
      const page = s0.color.toLowerCase() === "#00ff00" ? "page_2" : "page_1";
      sendJsonIfWritable(ws, { type: "navigate", page });
    }

    ws.on("message", (msg) => {
      let data;
      try {
        data = JSON.parse(msg.toString());
      } catch {
        console.warn("[CLIENT] Message non-JSON:", msg.toString());
        return;
      }

      if (Number.isInteger(data.key) && data.key >= 0 && data.key <= 4095) {
        if (data.type === "press") {
          if (debug) console.log("[CLIENT] press key", data.key);
          onPress?.(data.key);
        } else if (data.type === "release") {
          if (debug) console.log("[CLIENT] release key", data.key);
          onRelease?.(data.key);
        }
      }
    });

    ws.on("error", (error) => {
      if (debug) console.warn("[CLIENT] Erreur WebSocket:", error.message);
    });

    ws.on("close", () => {
      if (debug) console.log("[CLIENT] Client déconnecté");
      clients.delete(ws);
    });
  });

  return {
    broadcast,
    broadcastState,
    getClientCount: () => clients.size,
    close: () => {
      for (const ws of clients) ws.terminate();
      server.removeListener("upgrade", upgradeHandler);
      return new Promise((resolve) => wss.close(resolve));
    },
  };
}

module.exports = {
  buildSatelliteStatusMessage,
  buildStateMessage,
  canSendWithoutBackpressure,
  sendJsonIfWritable,
  createClientHub,
};

