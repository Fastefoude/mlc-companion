"use strict";

const wsState = document.getElementById("wsState");
const healthUpdatedAt = document.getElementById("healthUpdatedAt");
const sourceSelect = document.getElementById("sourceSelect");
const searchInput = document.getElementById("searchInput");
const pauseBtn = document.getElementById("pauseBtn");
const clearBtn = document.getElementById("clearBtn");
const bottomBtn = document.getElementById("bottomBtn");
const lineCount = document.getElementById("lineCount");
const logBox = document.getElementById("logBox");

const cards = {
  cpu: document.getElementById("cardCpu"),
  memory: document.getElementById("cardMemory"),
  temperature: document.getElementById("cardTemperature"),
  disk: document.getElementById("cardDisk"),
  availability: document.getElementById("cardAvailability"),
};

let paused = false;
let lines = [];
let ws = null;
let currentSource = "servercom";

function formatValue(value, suffix = "") {
  if (value === null || value === undefined || value === "unavailable") return "Indisponible";
  return `${value}${suffix}`;
}

function statusClass(state) {
  if (state === "ok") return "is-ok";
  if (state === "warning") return "is-warning";
  if (state === "critical") return "is-critical";
  return "is-unavailable";
}

function renderHealth(snapshot) {
  healthUpdatedAt.textContent = `Maj: ${new Date(snapshot.collectedAt).toLocaleTimeString()}`;

  cards.cpu.innerHTML = `<h3>CPU</h3><strong class="${statusClass(snapshot.cpu.status)}">${formatValue(snapshot.cpu.percentUsed, "%")}</strong><div class="muted">Load 1m: ${formatValue(snapshot.cpu.loadAverage1m)}</div>`;
  cards.memory.innerHTML = `<h3>Mémoire</h3><strong>${formatValue(snapshot.memory.percentUsed, "%")}</strong><div class="muted">Libre: ${formatValue(Math.round((snapshot.memory.availableKb || 0) / 1024), " MB")}</div>`;
  cards.temperature.innerHTML = `<h3>Température</h3><strong class="${statusClass(snapshot.temperature.status)}">${formatValue(snapshot.temperature.celsius, " °C")}</strong><div class="muted">État: ${snapshot.temperature.status || "unavailable"}</div>`;
  cards.disk.innerHTML = `<h3>Stockage</h3><strong>${formatValue(snapshot.disk.percentUsed, "%")}</strong><div class="muted">Libre: ${formatValue(Math.round((snapshot.disk.availableKb || 0) / 1024), " MB")}</div>`;

  const serviceState = snapshot.services.servercom.active && snapshot.services.companion.active ? "ok" : "critical";
  cards.availability.innerHTML = `<h3>Disponibilité</h3><strong class="${statusClass(serviceState)}">${serviceState === "ok" ? "Services actifs" : "Service dégradé"}</strong><div class="muted">Uptime: ${formatValue(snapshot.uptime.seconds, " s")}</div>`;
}

function renderLines() {
  const query = searchInput.value.trim().toLowerCase();
  const filtered = query ? lines.filter((line) => line.toLowerCase().includes(query)) : lines;
  lineCount.textContent = `${filtered.length} ligne${filtered.length > 1 ? "s" : ""}`;
  logBox.textContent = filtered.join("\n");
  if (!paused) logBox.scrollTop = logBox.scrollHeight;
}

function addLine(line) {
  if (!paused) {
    lines.push(line);
    if (lines.length > 2000) lines = lines.slice(-2000);
    renderLines();
  }
}

function connectWs() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/server-log/ws`);

  ws.onopen = () => {
    wsState.textContent = "WS: connecté";
    wsState.className = "pill is-ok";
    ws.send(JSON.stringify({ type: "subscribe", source: currentSource }));
  };

  ws.onclose = () => {
    wsState.textContent = "WS: fermé";
    wsState.className = "pill is-warning";
    setTimeout(connectWs, 1000);
  };

  ws.onerror = () => {
    wsState.textContent = "WS: erreur";
    wsState.className = "pill is-critical";
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch (_error) {
      return;
    }

    if (msg.type === "hello") {
      const sources = Array.isArray(msg.sources) ? msg.sources : [];
      sourceSelect.innerHTML = "";
      for (const source of sources) {
        const option = document.createElement("option");
        option.value = source.key;
        option.textContent = source.label;
        sourceSelect.append(option);
      }
      sourceSelect.value = currentSource;
    }

    if (msg.type === "line") addLine(msg.line);
  };
}

async function refreshHealth() {
  try {
    const response = await fetch("/server-log/api/health");
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error?.message || "health error");
    renderHealth(body);
  } catch (_error) {
    healthUpdatedAt.textContent = "Maj: indisponible";
  }
}

sourceSelect.addEventListener("change", () => {
  currentSource = sourceSelect.value;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "subscribe", source: currentSource }));
  }
});

searchInput.addEventListener("input", renderLines);
pauseBtn.addEventListener("click", () => {
  paused = !paused;
  pauseBtn.textContent = paused ? "Reprendre" : "Pause";
});
clearBtn.addEventListener("click", () => {
  lines = [];
  renderLines();
});
bottomBtn.addEventListener("click", () => {
  logBox.scrollTop = logBox.scrollHeight;
});

connectWs();
refreshHealth();
setInterval(refreshHealth, 2000);
