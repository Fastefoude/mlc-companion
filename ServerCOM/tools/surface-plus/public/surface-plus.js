const form = document.getElementById("configForm");
const hostInput = document.getElementById("hostInput");
const satPortInput = document.getElementById("satPortInput");
const picoPortInput = document.getElementById("picoPortInput");
const deviceIdInput = document.getElementById("deviceIdInput");
const productNameInput = document.getElementById("productNameInput");
const serialInput = document.getElementById("serialInput");
const mappingInput = document.getElementById("mappingInput");
const configPath = document.getElementById("configPath");
const message = document.getElementById("message");
const runtimeBadge = document.getElementById("runtimeBadge");
const runtimeDetail = document.getElementById("runtimeDetail");
const logs = document.getElementById("logs");
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const restartBtn = document.getElementById("restartBtn");
const reloadConfigBtn = document.getElementById("reloadConfigBtn");
const saveMappingBtn = document.getElementById("saveMappingBtn");
const gridMeta = document.getElementById("gridMeta");
const surfaceGrid = document.getElementById("surfaceGrid");
const selectedKeyTitle = document.getElementById("selectedKeyTitle");
const selectedKeyCommands = document.getElementById("selectedKeyCommands");
const actionList = document.getElementById("actionList");

let currentMapping = {};
let currentPicoConfig = {};
let selectedKey = 0;
let selectedAction = null;
let draggedAction = null;
const API_BASE = location.pathname.startsWith("/surface-plus/") ? "/surface-plus" : "";

function showMessage(text, isError = false) {
  message.textContent = text;
  message.style.color = isError ? "#f87171" : "#93c5fd";
}

function setupCollapsibleSections() {
  document.querySelectorAll("[data-collapsible]").forEach((panel) => {
    const toggle = panel.querySelector("[data-collapse-toggle]");
    const body = panel.querySelector(".panelBody");
    if (!toggle || !body) return;

    toggle.addEventListener("click", () => {
      const collapsed = panel.classList.toggle("collapsed");
      toggle.textContent = collapsed ? "Derouler" : "Replier";
    });
  });
}

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || "Erreur API");
  return data;
}

async function loadConfig() {
  const data = await api("/api/config");
  const cfg = data.config || {};
  hostInput.value = cfg.host || "";
  satPortInput.value = cfg.sat_port || "";
  picoPortInput.value = cfg.port || cfg.pico_port || "AUTO";
  deviceIdInput.value = cfg.device_id || "";
  productNameInput.value = cfg.product_name || "";
  serialInput.value = cfg.serial || "";
  currentMapping = cfg.mapping || {};
  mappingInput.value = JSON.stringify(currentMapping, null, 2);
  configPath.textContent = `Profil: ${data.configPath}`;
  renderMappingViews();
}

async function saveCurrentConfig() {
  const mapping = JSON.parse(mappingInput.value || "{}");
  await api("/api/config", {
    method: "POST",
    body: JSON.stringify({
      host: hostInput.value,
      sat_port: Number(satPortInput.value),
      port: picoPortInput.value,
      pico_port: picoPortInput.value,
      device_id: deviceIdInput.value,
      product_name: productNameInput.value,
      serial: serialInput.value,
      mapping,
    }),
  });
  currentMapping = mapping;
  renderMappingViews();
}

async function refreshStatus() {
  try {
    const data = await api("/api/status");
    runtimeBadge.className = `badge ${data.running ? "badge-green" : "badge-grey"}`;
    runtimeBadge.textContent = data.running ? "Actif" : "Arrêté";
    runtimeDetail.textContent = data.running
      ? `Bridge Pico actif · processus ${data.pid}`
      : "Le bridge Pico est arrêté. Démarrez-le lorsque la surface USB est raccordée.";
    currentPicoConfig = data.picoConfig || {};
    renderMappingViews();
    logs.textContent = (data.logs || []).join("\n");
    logs.scrollTop = logs.scrollHeight;
  } catch (e) {
    runtimeBadge.className = "badge badge-red";
    runtimeBadge.textContent = "Indisponible";
    runtimeDetail.textContent = "Impossible de lire le statut du runtime Surface Plus.";
  }
}

function getKeyNumber(value) {
  const key = Number(value?.key);
  return Number.isInteger(key) && key >= 0 ? key : null;
}

function extractKey(text) {
  const match = String(text || "").match(/KEY(\d+)/);
  return match ? Number(match[1]) : null;
}

function defaultMappingFromPicoConfig() {
  const mapping = {};

  for (const [name, value] of Object.entries(currentPicoConfig || {})) {
    const key = extractKey(value);
    if (key === null) continue;

    if (name.startsWith("ENC") && String(value).includes("KEY")) {
      if (String(value).includes("ROTATE")) {
        mapping[`${name}:RIGHT`] = { key, type: "rotate", direction: 1 };
        mapping[`${name}:LEFT`] = { key, type: "rotate", direction: -1 };
      }
      if (String(value).includes("SW")) {
        mapping[`${name}:SW_DOWN`] = { key, type: "press", pressed: true };
        mapping[`${name}:SW_UP`] = { key, type: "press", pressed: false };
      }
    }

    if (name.startsWith("BTN") && String(value).includes("KEY")) {
      mapping[`${name}:DOWN`] = { key, type: "press", pressed: true };
      mapping[`${name}:UP`] = { key, type: "press", pressed: false };
    }

    if (name.startsWith("JOY_") && String(value).startsWith("KEY")) {
      const action = name.slice(4);
      if (action === "SW") {
        mapping["JOY:SW_DOWN"] = { key, type: "press", pressed: true };
        mapping["JOY:SW_UP"] = { key, type: "press", pressed: false };
      } else {
        mapping[`JOY:${action}`] = { key, type: "press", pressed: true };
      }
    }
  }

  return mapping;
}

function getEffectiveMapping() {
  return { ...defaultMappingFromPicoConfig(), ...(currentMapping || {}) };
}

function getGridShape() {
  const mappedKeys = Object.values(getEffectiveMapping())
    .map(getKeyNumber)
    .filter((key) => key !== null);
  const maxMappedKey = mappedKeys.length ? Math.max(...mappedKeys) : 0;
  const receivedTotal = Number(currentPicoConfig.KEYS_TOTAL);
  const receivedPerRow = Number(currentPicoConfig.KEYS_PER_ROW);
  const total = Number.isInteger(receivedTotal) && receivedTotal > 0 ? receivedTotal : Math.max(32, maxMappedKey + 1);
  const perRow = Number.isInteger(receivedPerRow) && receivedPerRow > 0 ? receivedPerRow : 8;
  return { total, perRow };
}

function groupCommandsByKey() {
  const byKey = new Map();
  for (const [eventName, command] of Object.entries(currentMapping || {})) {
    const key = getKeyNumber(command);
    if (key === null) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ eventName, command });
  }
  return byKey;
}

function formatCommand(item) {
  const type = item.command?.type || "press";
  if (type === "rotate") {
    const direction = Number(item.command.direction || 1) > 0 ? "droite" : "gauche";
    return `${item.eventName} -> KEY-ROTATE ${direction}`;
  }
  const pressed = item.command?.pressed === false ? "release" : "press";
  return `${item.eventName} -> KEY-PRESS ${pressed}`;
}

function setMappingTextarea(mapping) {
  currentMapping = mapping;
  mappingInput.value = JSON.stringify(currentMapping, null, 2);
}

function renderMappingViews() {
  currentMapping = readMappingFromTextarea();
  renderGrid();
  renderSelectedKey();
  renderActionList();
}

function readMappingFromTextarea() {
  try {
    return JSON.parse(mappingInput.value || "{}");
  } catch (e) {
    return currentMapping || {};
  }
}

function hasSavedAssignment(eventName) {
  return Object.prototype.hasOwnProperty.call(currentMapping || {}, eventName);
}

function renderGrid() {
  const { total, perRow } = getGridShape();
  const byKey = groupCommandsByKey();
  surfaceGrid.innerHTML = "";
  surfaceGrid.style.gridTemplateColumns = `repeat(${perRow}, minmax(58px, 1fr))`;
  gridMeta.textContent = `${total} touches, ${perRow} par ligne`;

  for (let key = 0; key < total; key += 1) {
    const commands = byKey.get(key) || [];
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "keyCell";
    if (commands.length) cell.classList.add("mapped");
    if (selectedKey === key) cell.classList.add("selected");
    if (selectedAction) cell.classList.add("assignable");
    const labels = commands.slice(0, 2).map((item) => item.eventName).join(", ");
    const more = commands.length > 2 ? ` +${commands.length - 2}` : "";
    cell.innerHTML = `<strong>${key}</strong><span>${labels}${more}</span>`;
    cell.title = commands.map(formatCommand).join("\n") || `Touche ${key}`;
    cell.addEventListener("dragover", (event) => {
      if (!draggedAction) return;
      event.preventDefault();
      cell.classList.add("dropTarget");
    });
    cell.addEventListener("dragleave", () => {
      cell.classList.remove("dropTarget");
    });
    cell.addEventListener("drop", (event) => {
      event.preventDefault();
      cell.classList.remove("dropTarget");
      const eventName =
        event.dataTransfer?.getData("text/plain") || draggedAction || "";
      if (!eventName) return;
      selectedKey = key;
      selectedAction = eventName;
      assignActionToKey(eventName, key);
      draggedAction = null;
    });
    cell.addEventListener("click", () => {
      selectedKey = key;
      if (selectedAction) {
        assignActionToKey(selectedAction, key);
      }
      renderGrid();
      renderSelectedKey();
    });
    surfaceGrid.appendChild(cell);
  }
}

function renderSelectedKey() {
  const byKey = groupCommandsByKey();
  const commands = byKey.get(selectedKey) || [];
  selectedKeyTitle.textContent = `Touche ${selectedKey}`;
  selectedKeyCommands.innerHTML = "";

  if (!commands.length) {
    selectedKeyCommands.textContent = "Aucune commande associee.";
    return;
  }

  for (const item of commands) {
    const row = document.createElement("div");
    row.className = "commandItem";
    row.innerHTML = `<div><strong>${item.eventName}</strong><span>${formatCommand(item)}</span></div>`;
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "miniBtn";
    clearBtn.textContent = "Retirer";
    clearBtn.addEventListener("click", () => unassignAction(item.eventName));
    row.appendChild(clearBtn);
    selectedKeyCommands.appendChild(row);
  }
}

function renderActionList() {
  const rows = Object.entries(getEffectiveMapping()).sort((a, b) => {
    const ka = getKeyNumber(a[1]) ?? 99999;
    const kb = getKeyNumber(b[1]) ?? 99999;
    return ka - kb || a[0].localeCompare(b[0]);
  });

  if (!rows.length) {
    actionList.textContent = "Aucun mapping sauvegarde. Le runtime utilisera le mapping auto si la CFG Pico le permet.";
    return;
  }

  actionList.innerHTML = "";
  for (const [eventName, command] of rows) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "actionRow";
    row.draggable = true;
    if (selectedAction === eventName) row.classList.add("selectedAction");
    const key = getKeyNumber(command);
    const saved = hasSavedAssignment(eventName);
    if (saved && key !== null) row.classList.add("assignedAction");
    row.innerHTML = `<span class="keyBadge">${
      saved && key !== null ? "KEY " + key : key !== null ? "Auto " + key : "Libre"
    }</span><strong>${eventName}</strong><span>${formatCommand({ eventName, command })}</span>`;
    row.addEventListener("dragstart", (event) => {
      draggedAction = eventName;
      selectedAction = eventName;
      row.classList.add("dragging");
      event.dataTransfer?.setData("text/plain", eventName);
      event.dataTransfer.effectAllowed = "move";
      renderGrid();
    });
    row.addEventListener("dragend", () => {
      draggedAction = null;
      row.classList.remove("dragging");
      renderGrid();
    });
    row.addEventListener("click", () => {
      selectedAction = selectedAction === eventName ? null : eventName;
      if (key !== null) selectedKey = key;
      renderGrid();
      renderSelectedKey();
      renderActionList();
    });
    actionList.appendChild(row);
  }
}

function assignActionToKey(eventName, key) {
  const mapping = readMappingFromTextarea();
  const source = mapping[eventName] || getEffectiveMapping()[eventName];
  if (!source) return;
  mapping[eventName] = { ...source, key };
  setMappingTextarea(mapping);
  showMessage(`${eventName} associe a KEY ${key}. Pense a enregistrer.`);
  renderMappingViews();
}

function unassignAction(eventName) {
  const mapping = readMappingFromTextarea();
  if (!mapping[eventName]) return;
  delete mapping[eventName];
  setMappingTextarea(mapping);
  showMessage(`${eventName} retire de la touche. Pense a enregistrer.`);
  renderMappingViews();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await saveCurrentConfig();
    showMessage("Profil enregistre. Redemarrez le runtime pour appliquer.");
  } catch (e) {
    showMessage(e.message, true);
  }
});

reloadConfigBtn.addEventListener("click", async () => {
  try {
    await loadConfig();
    showMessage("Profil recharge.");
  } catch (e) {
    showMessage(e.message, true);
  }
});

saveMappingBtn.addEventListener("click", async () => {
  try {
    await saveCurrentConfig();
    showMessage("Affectations enregistrees. Redemarrez le runtime pour appliquer.");
  } catch (e) {
    showMessage(e.message, true);
  }
});

startBtn.addEventListener("click", async () => {
  try {
    await api("/api/runtime/start", { method: "POST", body: "{}" });
    showMessage("Runtime demarre.");
    refreshStatus();
  } catch (e) {
    showMessage(e.message, true);
  }
});

stopBtn.addEventListener("click", async () => {
  try {
    await api("/api/runtime/stop", { method: "POST", body: "{}" });
    showMessage("Runtime arrete.");
    refreshStatus();
  } catch (e) {
    showMessage(e.message, true);
  }
});

restartBtn.addEventListener("click", async () => {
  try {
    await api("/api/runtime/restart", { method: "POST", body: "{}" });
    showMessage("Redemarrage demande.");
    setTimeout(refreshStatus, 800);
  } catch (e) {
    showMessage(e.message, true);
  }
});

loadConfig().catch((e) => showMessage(e.message, true));
setupCollapsibleSections();
refreshStatus();
setInterval(refreshStatus, 1500);
