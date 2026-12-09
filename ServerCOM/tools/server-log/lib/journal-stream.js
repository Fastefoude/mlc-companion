"use strict";

const { spawn } = require("node:child_process");

const LOG_SOURCES = {
  servercom: {
    key: "servercom",
    label: "ServerCOM",
    unit: "serverCOM.service",
    args: ["-u", "serverCOM.service", "-f", "-n", "200", "--no-pager", "-o", "short-iso"],
  },
  companion: {
    key: "companion",
    label: "Companion",
    unit: "companion.service",
    args: ["-u", "companion.service", "-f", "-n", "200", "--no-pager", "-o", "short-iso"],
  },
  network: {
    key: "network",
    label: "Réseau (hostapd/dnsmasq)",
    unit: "hostapd.service,dnsmasq.service",
    args: ["-u", "hostapd.service", "-u", "dnsmasq.service", "-f", "-n", "200", "--no-pager", "-o", "short-iso"],
  },
  goodix: {
    key: "goodix",
    label: "Goodix",
    unit: "goodix-reprobe.service",
    args: ["-u", "goodix-reprobe.service", "-f", "-n", "200", "--no-pager", "-o", "short-iso"],
  },
  "system-events": {
    key: "system-events",
    label: "Événements système",
    unit: null,
    args: ["-b", "-p", "warning..alert", "-f", "-n", "200", "--no-pager", "-o", "short-iso"],
  },
};

function resolveLogSource(key) {
  if (typeof key !== "string") return null;
  return LOG_SOURCES[key] || null;
}

function listLogSources() {
  return Object.values(LOG_SOURCES).map((source) => ({
    key: source.key,
    label: source.label,
    unit: source.unit,
  }));
}

function startJournalStream(source, onLine, onClose, options = {}) {
  const spawnImpl = options.spawnImpl || spawn;
  const child = spawnImpl("journalctl", source.args, {
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = String(line).trim();
      if (trimmed) onLine(trimmed);
    }
  });

  child.stderr.on("data", (chunk) => {
    const message = String(chunk).trim();
    if (message) onLine(`[journalctl stderr] ${message}`);
  });

  child.on("error", (error) => {
    const message = String(error?.message || error || "journalctl indisponible").trim();
    onLine(`[journalctl unavailable] ${message}`);
  });

  child.on("close", (code) => onClose(code));

  return {
    stop() {
      try {
        child.kill("SIGTERM");
      } catch (_) {}
    },
  };
}

function createJournalHub(options = {}) {
  const maxLines = Number(options.maxLines || 500);
  const startStream = options.startStream || startJournalStream;
  const restartDelayMs = Number(options.restartDelayMs || 1000);

  const states = new Map();

  function ensureState(source) {
    let state = states.get(source.key);
    if (state) return state;

    state = {
      source,
      subscribers: new Set(),
      lines: [],
      stream: null,
      debugStream: null,
      stopTimer: null,
    };

    const onLine = (line) => {
      state.lines.push(line);
      if (state.lines.length > maxLines) state.lines.shift();
      for (const subscriber of state.subscribers) subscriber(line);
    };

    const onClose = (code) => {
      state.stream = null;
      state.debugStream = null;
      onLine(`[journalctl] stopped (code=${code})`);
      if (state.subscribers.size > 0) {
        setTimeout(() => {
          if (state.subscribers.size > 0 && !state.stream) {
            const stream = startStream(state.source, onLine, onClose);
            state.stream = stream;
            state.debugStream = stream;
          }
        }, restartDelayMs);
      }
    };

    states.set(source.key, state);
    return state;
  }

  function subscribe(key, onLine) {
    const source = resolveLogSource(key);
    if (!source) return null;

    const state = ensureState(source);
    if (state.stopTimer) {
      clearTimeout(state.stopTimer);
      state.stopTimer = null;
    }

    for (const line of state.lines) onLine(line);

    state.subscribers.add(onLine);
    if (!state.stream) {
      const stream = startStream(source, (line) => {
        state.lines.push(line);
        if (state.lines.length > maxLines) state.lines.shift();
        for (const subscriber of state.subscribers) subscriber(line);
      }, (code) => {
        state.stream = null;
        state.debugStream = null;
        const marker = `[journalctl] stopped (code=${code})`;
        state.lines.push(marker);
        if (state.lines.length > maxLines) state.lines.shift();
        for (const subscriber of state.subscribers) subscriber(marker);
        if (state.subscribers.size > 0) {
          setTimeout(() => {
            if (state.subscribers.size > 0 && !state.stream) {
              const restarted = startStream(source, (line) => {
                state.lines.push(line);
                if (state.lines.length > maxLines) state.lines.shift();
                for (const subscriber of state.subscribers) subscriber(line);
              }, () => {});
              state.stream = restarted;
              state.debugStream = restarted;
            }
          }, restartDelayMs);
        }
      });
      state.stream = stream;
      state.debugStream = stream;
    }

    return () => {
      state.subscribers.delete(onLine);
      if (state.subscribers.size === 0 && state.stream) {
        state.stream.stop();
        state.stream = null;
        state.debugStream = null;
      }
    };
  }

  function getDebugStream(key) {
    return states.get(key)?.debugStream || null;
  }

  return {
    subscribe,
    listLogSources,
    resolveLogSource,
    getDebugStream,
  };
}

module.exports = {
  LOG_SOURCES,
  resolveLogSource,
  listLogSources,
  startJournalStream,
  createJournalHub,
};
