const outputNameEl = document.getElementById("outputName");
const currentRotationEl = document.getElementById("currentRotation");
const currentSleepEl = document.getElementById("currentSleep");
const rotationInput = document.getElementById("rotationInput");
const sleepInput = document.getElementById("sleepInput");
const statusMsg = document.getElementById("statusMsg");
const actionMsg = document.getElementById("actionMsg");
const saveRotationBtn = document.getElementById("saveRotationBtn");
const saveSleepBtn = document.getElementById("saveSleepBtn");
const API_BASE = location.pathname.startsWith("/display/") ? "/display" : "";

function renderStatus(body) {
  const display = body.display;
  outputNameEl.textContent = display.outputName || "inconnue";
  currentRotationEl.textContent = `${display.rotation}°`;
  currentSleepEl.textContent = display.sleep.enabled
    ? `${display.sleep.timeoutMinutes} min`
    : "désactivée";
  rotationInput.value = String(display.rotation);
  sleepInput.value = display.sleep.enabled ? String(display.sleep.timeoutMinutes) : "off";
}

async function loadStatus() {
  statusMsg.textContent = "Chargement...";
  const response = await fetch(`${API_BASE}/api/display/status`, { cache: "no-store" });
  const body = await response.json();
  if (!response.ok || !body.ok) {
    statusMsg.textContent = body?.error?.message || "État indisponible";
    return;
  }
  renderStatus(body);
  statusMsg.textContent = "État relu.";
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { response, body: await response.json() };
}

saveRotationBtn.addEventListener("click", async () => {
  actionMsg.textContent = "Enregistrement rotation...";
  const { response, body } = await postJson(`${API_BASE}/api/display/rotation`, {
    rotation: Number(rotationInput.value),
  });
  if (!response.ok || !body.ok) {
    actionMsg.textContent = body?.error?.message || "Erreur rotation";
    return;
  }
  renderStatus(body);
  actionMsg.textContent = body.requiresKioskRestart
    ? "Rotation enregistrée. Redémarrage kiosk requis."
    : "Rotation appliquée.";
});

saveSleepBtn.addEventListener("click", async () => {
  actionMsg.textContent = "Enregistrement veille...";
  const value = sleepInput.value;
  const payload = value === "off" ? { enabled: false } : { enabled: true, timeoutMinutes: Number(value) };
  const { response, body } = await postJson(`${API_BASE}/api/display/sleep`, payload);
  if (!response.ok || !body.ok) {
    actionMsg.textContent = body?.error?.message || "Erreur veille";
    return;
  }
  renderStatus(body);
  actionMsg.textContent = body.requiresKioskRestart
    ? "Veille enregistrée. Redémarrage kiosk requis."
    : "Veille appliquée.";
});

loadStatus().catch((error) => {
  statusMsg.textContent = error.message;
});
