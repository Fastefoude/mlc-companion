const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function loadReceiver() {
  return import(
    pathToFileURL(
      path.join(
        __dirname,
        "..",
        "tools",
        "editor",
        "src",
        "editorLiveFeedback.js"
      )
    )
  );
}

function gatewayState() {
  // Contrat réellement produit par src/ws/clientHub.js: buildStateMessage().
  return {
    type: "state",
    version: 1,
    deviceId: "panel:internalCOM",
    key: 7,
    color: "#00ff00",
    textColor: "#ffffff",
    textBase64: "T0s=",
    pressed: false,
    bitmapDataUrl: null,
    bitmapFormat: null,
    bitmapFresh: false,
  };
}

test("live feedback reads the versioned gateway state and never writes an editor click", async () => {
  const { createEditorLiveFeedbackReceiver } = await loadReceiver();
  const socket = {
    sent: [],
    close() { this.closed = true; },
  };
  const received = [];
  const statuses = [];
  const receiver = createEditorLiveFeedbackReceiver({
    createWebSocket: () => socket,
    onState: (message) => received.push(message),
    onStatus: (status) => statuses.push(status),
  });

  receiver.start();
  socket.onopen();
  socket.onmessage({ data: JSON.stringify(gatewayState()) });
  socket.onmessage({ data: JSON.stringify({ type: "press", key: 7 }) });
  socket.onmessage({ data: JSON.stringify({ type: "sat-status", connected: true }) });

  assert.deepEqual(received, [gatewayState()]);
  assert.deepEqual(statuses, [{ connected: true }, { connected: true }]);
  assert.deepEqual(socket.sent, []);
  receiver.stop();
  assert.equal(socket.closed, true);
});

test("live feedback reconnects after a browser relay close and stop cancels reconnection", async () => {
  const { createEditorLiveFeedbackReceiver } = await loadReceiver();
  const sockets = [];
  const timers = [];
  const statuses = [];
  const receiver = createEditorLiveFeedbackReceiver({
    createWebSocket: () => {
      const socket = { close() { this.closed = true; } };
      sockets.push(socket);
      return socket;
    },
    scheduleReconnect: (callback) => {
      timers.push(callback);
      return callback;
    },
    cancelReconnect: (timer) => {
      const index = timers.indexOf(timer);
      if (index >= 0) timers.splice(index, 1);
    },
    onStatus: (status) => statuses.push(status),
  });

  receiver.start();
  sockets[0].onopen();
  sockets[0].onclose();
  assert.equal(timers.length, 1);
  timers.shift()();
  assert.equal(sockets.length, 2);
  sockets[1].onopen();
  receiver.stop();

  assert.deepEqual(statuses, [
    { connected: true },
    { connected: false },
    { connected: true },
  ]);
  assert.equal(sockets[1].closed, true);
  assert.equal(timers.length, 0);
});

test("normalization enables only an explicit editor live feedback option", async () => {
  const { normalizeEditorLiveFeedback } = await loadReceiver();
  assert.deepEqual(normalizeEditorLiveFeedback({ enabled: true, ignored: true }), { enabled: true });
  assert.equal(normalizeEditorLiveFeedback({ enabled: false }), undefined);
  assert.equal(normalizeEditorLiveFeedback(), undefined);
});
