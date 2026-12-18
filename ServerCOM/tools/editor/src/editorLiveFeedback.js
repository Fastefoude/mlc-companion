export function normalizeEditorLiveFeedback(value) {
  return value?.enabled === true ? { enabled: true } : undefined;
}

export function createEditorLiveFeedbackReceiver({
  createWebSocket,
  onState,
  onStatus,
  scheduleReconnect = (callback) => setTimeout(callback, 3000),
  cancelReconnect = (handle) => clearTimeout(handle),
} = {}) {
  let socket = null;
  let reconnectHandle = null;
  let stopped = false;

  function receive(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message?.type === "state" && message.version === 1 && Number.isInteger(message.key) && message.key >= 0) {
      onState?.(message);
    }
    if (message?.type === "sat-status") {
      onStatus?.({ connected: message.connected === true });
    }
  }

  function clearReconnect() {
    if (reconnectHandle === null) return;
    cancelReconnect(reconnectHandle);
    reconnectHandle = null;
  }

  function queueReconnect() {
    if (stopped || reconnectHandle !== null) return;
    reconnectHandle = scheduleReconnect(() => {
      reconnectHandle = null;
      if (!stopped) start();
    });
  }

  function start() {
    stopped = false;
    if (socket || typeof createWebSocket !== "function") return;

    let active;
    try {
      active = createWebSocket();
    } catch {
      onStatus?.({ connected: false });
      queueReconnect();
      return;
    }
    if (!active) {
      onStatus?.({ connected: false });
      queueReconnect();
      return;
    }

    socket = active;
    active.onopen = () => {
      if (socket === active && !stopped) onStatus?.({ connected: true });
    };
    active.onmessage = (event) => {
      if (socket === active && !stopped) receive(event?.data);
    };
    active.onerror = () => {
      if (socket === active && !stopped) onStatus?.({ connected: false });
    };
    active.onclose = () => {
      if (socket !== active) return;
      socket = null;
      if (stopped) return;
      onStatus?.({ connected: false });
      queueReconnect();
    };
  }

  function stop() {
    stopped = true;
    clearReconnect();
    const active = socket;
    socket = null;
    if (active && typeof active.close === "function") active.close();
  }

  return { start, stop, receive };
}
