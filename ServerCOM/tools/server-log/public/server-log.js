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
const variableForm = document.getElementById("variableForm");
const variableKey = document.getElementById("variableKey");
const variableLabel = document.getElementById("variableLabel");
const variableSource = document.getElementById("variableSource");
const connectionLabelField = document.getElementById("connectionLabelField");
const internalExpressionField = document.getElementById("internalExpressionField");
const internalExpression = document.getElementById("internalExpression");
const connectionLabel = document.getElementById("connectionLabel");
const variableId = document.getElementById("variableId");
const variableType = document.getElementById("variableType");
const variableUnit = document.getElementById("variableUnit");
const variableAddBtn = document.getElementById("variableAddBtn");
const variableCancelBtn = document.getElementById("variableCancelBtn");
const toolVariablesList = document.getElementById("toolVariablesList");
const toolVariablesEmpty = document.getElementById("toolVariablesEmpty");
const toolVariablesStatus = document.getElementById("toolVariablesStatus");
const toolVariablesSave = document.getElementById("toolVariablesSave");
const cadenceSeconds = document.getElementById("cadenceSeconds");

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

let declarationsRevision = null;
let declarations = [];
let editingKey = null;

function setVariablesStatus(message, state = "") {
  toolVariablesStatus.textContent = message;
  toolVariablesStatus.className = `pill ${state}`.trim();
}
function syncSource() {
  const isInternal = variableSource.value === "companion-expression";
  const isModule = variableSource.value === "companion-variable";
  connectionLabelField.hidden = !isModule;
  connectionLabel.required = isModule;
  internalExpressionField.hidden = !isInternal;
  internalExpression.required = isInternal;
  if (!isModule) connectionLabel.value = "";
  if (!isInternal) internalExpression.value = "";
}
function resetVariableForm() {
  variableForm.reset(); editingKey = null; variableAddBtn.textContent = "Ajouter"; variableCancelBtn.hidden = true; syncSource();
}
function renderVariables() {
  toolVariablesList.replaceChildren();
  for (const item of declarations) {
    const row = document.createElement("tr");
    const texts = [item.label ? `${item.label} (${item.key})` : item.key, item.source === "companion-variable" ? `Module : ${item.connectionLabel} → ${item.variableId}` : `Custom Variable : ${item.variableId}`, item.unit ? `${item.type} · ${item.unit}` : item.type];
    for (const text of texts) { const cell = document.createElement("td"); cell.textContent = text; row.append(cell); }
    const actions = document.createElement("td");
    const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Modifier";
    edit.onclick = () => { editingKey = item.key; variableKey.value = item.key; variableLabel.value = item.label || ""; variableSource.value = item.source === "companion-variable" ? "companion-expression" : item.source; syncSource(); internalExpression.value = variableSource.value === "companion-expression" ? `$(${item.connectionLabel}:${item.variableId})` : ""; connectionLabel.value = item.connectionLabel || ""; variableId.value = item.variableId; variableType.value = item.type; variableUnit.value = item.unit || ""; variableAddBtn.textContent = "Mettre à jour"; variableCancelBtn.hidden = false; };
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "button-danger"; remove.textContent = "Retirer";
    remove.onclick = () => { declarations = declarations.filter((value) => value.key !== item.key); renderVariables(); toolVariablesSave.disabled = false; setVariablesStatus("Modification non enregistrée", "is-warning"); };
    actions.append(edit, remove); row.append(actions); toolVariablesList.append(row);
  }
  toolVariablesEmpty.hidden = declarations.length > 0;
}
async function loadVariables() {
  try {
    const response = await fetch("/server-log/api/telemetry/v1/declarations"); const body = await response.json(); if (!response.ok) throw new Error();
    declarationsRevision = body.revision; declarations = body.configuration.variables; cadenceSeconds.value = body.configuration.cadenceSeconds; renderVariables(); setVariablesStatus(`${declarations.length} variable(s) déclarée(s)`, "is-ok");
  } catch (_error) { setVariablesStatus("Configuration indisponible", "is-critical"); }
}
async function saveVariables() {
  const cadence = Number(cadenceSeconds.value); if (!declarationsRevision || !Number.isInteger(cadence) || cadence < 1) return setVariablesStatus("Cadence invalide", "is-critical");
  toolVariablesSave.disabled = true;
  try {
    const response = await fetch("/server-log/api/telemetry/v1/declarations", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: declarationsRevision, configuration: { formatVersion: 1, cadenceSeconds: cadence, variables: declarations } }) });
    const body = await response.json(); if (response.status === 409) { await loadVariables(); return setVariablesStatus("Conflit : configuration rechargée", "is-warning"); } if (!response.ok) throw new Error();
    declarationsRevision = body.revision; declarations = body.configuration.variables; renderVariables(); setVariablesStatus("Enregistré", "is-ok");
  } catch (_error) { setVariablesStatus("Enregistrement refusé : vérifie les champs", "is-critical"); } finally { toolVariablesSave.disabled = false; }
}
variableSource.addEventListener("change", syncSource);
variableCancelBtn.addEventListener("click", resetVariableForm);
variableForm.addEventListener("submit", (event) => {
  event.preventDefault(); const item = { key: variableKey.value.trim(), source: variableSource.value, variableId: variableId.value.trim(), type: variableType.value }; const label = variableLabel.value.trim(); const unit = variableUnit.value.trim(); if (label) item.label = label; if (unit) item.unit = unit; if (item.source === "companion-expression") { const match = /^\$\(([^():]+):([^()\s]+)\)$/.exec(internalExpression.value.trim()); if (!match) return setVariablesStatus("Expression attendue : $(connexion:nom_variable)", "is-critical"); item.source = "companion-variable"; item.connectionLabel = match[1].trim(); item.variableId = match[2].trim(); } else if (item.source === "companion-variable") item.connectionLabel = connectionLabel.value.trim();
  if (declarations.some((value) => value.key === item.key && value.key !== editingKey)) return setVariablesStatus("Cette clé est déjà déclarée", "is-critical");
  declarations = editingKey ? declarations.map((value) => value.key === editingKey ? item : value) : [...declarations, item]; renderVariables(); resetVariableForm(); toolVariablesSave.disabled = false; setVariablesStatus("Modification non enregistrée", "is-warning");
});
cadenceSeconds.addEventListener("input", () => { toolVariablesSave.disabled = false; });
toolVariablesSave.addEventListener("click", saveVariables);
syncSource();

const toolVariablesMonitor = createToolVariablesMonitorUi({ document, fetch });

connectWs();
refreshHealth();
loadVariables();
toolVariablesMonitor.refresh();
setInterval(refreshHealth, 2000);
setInterval(() => toolVariablesMonitor.refresh(), 2000);
