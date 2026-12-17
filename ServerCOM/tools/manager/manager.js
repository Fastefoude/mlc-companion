// manager/manager.js

// ------------------------------
// Elements
// ------------------------------
const wsState = document.getElementById("wsState");
const satState = document.getElementById("satState");

const dotWs = document.getElementById("dot-ws");
const dotSat = document.getElementById("dot-sat");

const satErr = document.getElementById("satErr");
const svcErr = document.getElementById("svcErr");
const settingsMsg = document.getElementById("settingsMsg");

const openKioskBtn = document.getElementById("openKioskBtn");
const openEditorBtn = document.getElementById("openEditorBtn");
const openConfigurationBtn = document.getElementById("openConfigurationBtn");
const configurationDialog = document.getElementById("configurationDialog");
const configurationCloseBtn = document.getElementById("configurationCloseBtn");
const configurationTabs = Array.from(document.querySelectorAll("[role=tab][data-configuration-tab]"));
const configurationPanels = Array.from(document.querySelectorAll("[role=tabpanel][data-configuration-panel]"));
const configurationSettingsPanel = document.getElementById("configurationSettingsPanel");
const configurationSecurityBtn = document.getElementById("configurationSecurityBtn");
const dashboardGrid = document.querySelector(".dashboard-grid");
const homeSettings = document.getElementById("homeSettings");
const openCompanionUiBtn = document.getElementById("openCompanionUiBtn");
const openSurfacePlusBtn = document.getElementById("openSurfacePlusBtn");
const openModuleManagerBtn = document.getElementById("openModuleManagerBtn");
const surfacePlusAutostartInput = document.getElementById(
  "surfacePlusAutostartInput"
);
const surfacePlusAutostartState = document.getElementById(
  "surfacePlusAutostartState"
);
const restartServercomBtn = document.getElementById("restartServercomBtn");
const rebootPiBtn = document.getElementById("rebootPiBtn");

// Pi Health elements
const piHealthCpu = document.getElementById("piHealthCpu");
const piHealthRam = document.getElementById("piHealthRam");
const piHealthRamDetails = document.getElementById("piHealthRamDetails");
const piHealthDisk = document.getElementById("piHealthDisk");
const piHealthDiskDetails = document.getElementById("piHealthDiskDetails");
const piHealthTemp = document.getElementById("piHealthTemp");
const piHealthCpuBar = document.getElementById("piHealthCpuBar");
const piHealthRamBar = document.getElementById("piHealthRamBar");
const piHealthDiskBar = document.getElementById("piHealthDiskBar");
const systemHealthLastUpdate = document.getElementById("systemHealthLastUpdate");

// ------------------------------
// Helpers UI
// ------------------------------
const globalSystemState = document.getElementById("globalSystemState");
const globalState = new Map();

function refreshGlobalState() {
  if (!globalSystemState) return;

  const expected = ["wsState", "satState"];
  const values = expected.map((id) => globalState.get(id));
  globalSystemState.classList.remove("badge-grey", "badge-green", "badge-orange", "badge-red");

  if (values.some((value) => value === false)) {
    globalSystemState.textContent = "Attention";
    globalSystemState.classList.add("badge-red");
  } else if (values.every((value) => value === true)) {
    globalSystemState.textContent = "Opérationnel";
    globalSystemState.classList.add("badge-green");
  } else if (values.some((value) => value === true)) {
    globalSystemState.textContent = "Partiel";
    globalSystemState.classList.add("badge-orange");
  } else {
    globalSystemState.textContent = "Vérification";
    globalSystemState.classList.add("badge-grey");
  }
}

function setState(el, text, ok) {
  if (!el) return;
  el.textContent = text;
  el.classList.remove("state-ok", "state-bad", "state-warn");

  if (ok === true) el.classList.add("state-ok");
  else if (ok === false) el.classList.add("state-bad");
  else el.classList.add("state-warn");

  globalState.set(el.id, ok);
  refreshGlobalState();
}

function setDot(dotEl, ok) {
  if (!dotEl) return;
  dotEl.classList.remove("ok", "bad", "warn");
  if (ok === true) dotEl.classList.add("ok");
  else if (ok === false) dotEl.classList.add("bad");
  else dotEl.classList.add("warn");
}

// ------------------------------
// Top shortcuts
// ------------------------------
if (openKioskBtn) {
  openKioskBtn.addEventListener("click", () => {
    window.open("/kiosk.html", "_blank", "noopener");
  });
}

if (openEditorBtn) {
  openEditorBtn.addEventListener("click", () => {
    window.open("/editor/", "_blank", "noopener");
  });
}

function activateConfigurationTab(name, { focus = false } = {}) {
  const selectedTab = configurationTabs.find((tab) => tab.dataset.configurationTab === name) || configurationTabs[0];
  if (!selectedTab) return;

  for (const tab of configurationTabs) {
    const selected = tab === selectedTab;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of configurationPanels) {
    panel.hidden = panel.dataset.configurationPanel !== selectedTab.dataset.configurationTab;
  }
  if (selectedTab.dataset.configurationTab === "settings") moveHomeSettingsToConfiguration();
  else moveHomeSettingsToDashboard();
  if (focus) selectedTab.focus();
}

function moveHomeSettingsToConfiguration() {
  if (homeSettings && configurationSettingsPanel) configurationSettingsPanel.append(homeSettings);
}

function moveHomeSettingsToDashboard() {
  if (homeSettings && dashboardGrid) dashboardGrid.append(homeSettings);
}

function openConfiguration() {
  if (!configurationDialog) return;
  activateConfigurationTab("network");
  if (!configurationDialog.open) configurationDialog.showModal();
  if (location.hash !== "#configuration") history.replaceState(null, "", "#configuration");
}

function closeConfiguration() {
  if (!configurationDialog?.open) return;
  configurationDialog.close();
}

if (openConfigurationBtn) openConfigurationBtn.addEventListener("click", openConfiguration);
if (configurationCloseBtn) configurationCloseBtn.addEventListener("click", closeConfiguration);
if (configurationDialog) {
  configurationDialog.addEventListener("close", () => {
    moveHomeSettingsToDashboard();
    if (location.hash === "#configuration") history.replaceState(null, "", location.pathname);
    openConfigurationBtn?.focus();
  });
  configurationDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeConfiguration();
  });
}
for (const tab of configurationTabs) {
  tab.addEventListener("click", () => activateConfigurationTab(tab.dataset.configurationTab));
  tab.addEventListener("keydown", (event) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End", "Escape"].includes(event.key)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeConfiguration();
      return;
    }
    event.preventDefault();
    const index = configurationTabs.indexOf(tab);
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? configurationTabs.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + configurationTabs.length) % configurationTabs.length;
    activateConfigurationTab(configurationTabs[nextIndex].dataset.configurationTab, { focus: true });
  });
}
if (configurationSecurityBtn) {
  configurationSecurityBtn.addEventListener("click", () => {
    window.location.assign("/security/");
  });
}
if (location.hash === "#configuration") openConfiguration();

if (openCompanionUiBtn) {
  openCompanionUiBtn.addEventListener("click", () => {
    const host = location.hostname;
    window.open(`http://${host}:8000/`, "_blank", "noopener");
  });
}

if (openSurfacePlusBtn) {
  openSurfacePlusBtn.addEventListener("click", () => {
    window.open("/surface-plus/", "_blank", "noopener");
  });
}

if (openModuleManagerBtn) {
  openModuleManagerBtn.addEventListener("click", () => {
    window.open("/modules/", "_blank", "noopener");
  });
}

// ------------------------------
// Manager settings
// ------------------------------
function updateSurfacePlusCardVisibility(enabled) {
  if (!openSurfacePlusBtn) return;
  openSurfacePlusBtn.hidden = !enabled;
}

async function loadManagerConfig() {
  if (!surfacePlusAutostartInput) return;

  try {
    const j = await fetch("/manager/config", { cache: "no-store" }).then((r) =>
      r.json()
    );
    if (!j.ok) throw new Error(j.error || "bad response");
    surfacePlusAutostartInput.checked = !!j.surfacePlusAutostart;
    updateSurfacePlusCardVisibility(surfacePlusAutostartInput.checked);
    updateSurfacePlusAutostartLabel();
    if (settingsMsg) settingsMsg.textContent = "";
  } catch (e) {
    if (settingsMsg) settingsMsg.textContent = "Réglages indisponibles";
  }
}

function updateSurfacePlusAutostartLabel() {
  if (!surfacePlusAutostartInput || !surfacePlusAutostartState) return;
  const enabled = surfacePlusAutostartInput.checked;
  surfacePlusAutostartState.textContent = enabled ? "Activé" : "Désactivé";
  surfacePlusAutostartState.classList.toggle("enabled", enabled);
  surfacePlusAutostartState.classList.toggle("disabled", !enabled);
}

async function saveManagerConfig() {
  if (!surfacePlusAutostartInput) return;

  surfacePlusAutostartInput.disabled = true;
  updateSurfacePlusAutostartLabel();
  try {
    const r = await fetch("/manager/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        surfacePlusAutostart: surfacePlusAutostartInput.checked,
      }),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "bad response");
    surfacePlusAutostartInput.checked = !!j.surfacePlusAutostart;
    updateSurfacePlusCardVisibility(surfacePlusAutostartInput.checked);
    updateSurfacePlusAutostartLabel();
    if (settingsMsg) {
      settingsMsg.textContent =
        "Réglage enregistré. Appliqué au prochain démarrage de ServerCOM.";
    }
  } catch (e) {
    if (settingsMsg) settingsMsg.textContent = "Erreur sauvegarde réglage";
    surfacePlusAutostartInput.checked = !surfacePlusAutostartInput.checked;
    updateSurfacePlusCardVisibility(surfacePlusAutostartInput.checked);
    updateSurfacePlusAutostartLabel();
  } finally {
    surfacePlusAutostartInput.disabled = false;
  }
}

if (surfacePlusAutostartInput) {
  surfacePlusAutostartInput.addEventListener("change", () => {
    updateSurfacePlusCardVisibility(surfacePlusAutostartInput.checked);
    updateSurfacePlusAutostartLabel();
    saveManagerConfig();
  });
}

if (restartServercomBtn) {
  restartServercomBtn.addEventListener("click", async () => {
    const ok = window.confirm(
      "Redémarrer le service ServerCOM maintenant ? La page sera brièvement déconnectée."
    );
    if (!ok) return;

    restartServercomBtn.disabled = true;
    if (settingsMsg) settingsMsg.textContent = "Redémarrage demandé...";

    try {
      const r = await fetch("/manager/restart-servercom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "bad response");
      if (settingsMsg) {
        settingsMsg.textContent =
          "ServerCOM redémarre. Rafraîchissement dans quelques secondes.";
      }
      setTimeout(() => window.location.reload(), 6000);
    } catch (e) {
      restartServercomBtn.disabled = false;
      if (settingsMsg) settingsMsg.textContent = "Erreur redémarrage ServerCOM";
    }
  });
}

if (rebootPiBtn) {
  rebootPiBtn.addEventListener("click", async () => {
    if (!window.confirm("Redémarrer le Raspberry Pi ? Les interfaces seront indisponibles pendant le redémarrage.")) return;
    rebootPiBtn.disabled = true;
    if (settingsMsg) settingsMsg.textContent = "Redémarrage du Pi demandé. La connexion va être interrompue.";
    try {
      const response = await fetch("/manager/reboot-pi", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmed: true }) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error?.message || "Demande refusée");
    } catch (_error) {
      rebootPiBtn.disabled = false;
      if (settingsMsg) settingsMsg.textContent = "Le reboot du Pi n'a pas été accepté.";
    }
  });
}

// ------------------------------
// WebSocket status: navigateur <-> serveur (/ws)
// ------------------------------
(function setupLocalWS() {
  if (!wsState) return;

  try {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);

    setState(wsState, "connexion...", null);
    setDot(dotWs, null);

    ws.onopen = () => {
      setState(wsState, "connecté", true);
      setDot(dotWs, true);
    };

    ws.onclose = () => {
      setState(wsState, "déconnecté", false);
      setDot(dotWs, false);
    };

    ws.onerror = () => {
      setState(wsState, "erreur", false);
      setDot(dotWs, false);
    };
  } catch (e) {
    setState(wsState, "non dispo", false);
    setDot(dotWs, false);
  }
})();

// ------------------------------
// Satellite/Companion link status: serveur <-> Companion (via GET /status)
// ------------------------------
async function refreshSatelliteStatus() {
  if (!satState) return;

  try {
    const s = await fetch("/status", { cache: "no-store" }).then((r) =>
      r.json()
    );
    const connected = !!s?.satellite?.connected;

    if (connected) {
      setState(satState, "connecté", true);
      setDot(dotSat, true);
    } else {
      setState(satState, "déconnecté", false);
      setDot(dotSat, false);
    }

    if (satErr) {
      satErr.textContent = s?.satellite?.lastError
        ? String(s.satellite.lastError)
        : "";
    }
  } catch (e) {
    setState(satState, "inconnu", null);
    setDot(dotSat, null);
    if (satErr) satErr.textContent = "";
  }
}

// ------------------------------
// Pi Health Dashboard - Resources
// ------------------------------
function getHealthStatusClass(percent) {
  if (percent === null || percent === undefined) return "";
  if (percent >= 80) return "critical";
  if (percent >= 50) return "warning";
  return "ok";
}

function setBarFill(barEl, percent) {
  if (!barEl) return;
  const pct = Number(percent);
  if (!Number.isFinite(pct)) {
    barEl.style.width = "0%";
    barEl.className = "resource-bar-fill";
    return;
  }
  barEl.style.width = `${pct}%`;
  barEl.className = `resource-bar-fill ${getHealthStatusClass(pct)}`;
}

function formatMemGb(kb) {
  if (!Number.isFinite(kb)) return "---";
  const gb = kb / 1024 / 1024;
  return `${gb.toFixed(1)} Go`;
}

function getResourceStatusClass(percent) {
  if (percent === null || percent === undefined) return "";
  if (percent >= 80) return "bad";
  if (percent >= 50) return "warn";
  return "ok";
}

async function refreshPiHealth() {
  if (!piHealthCpu) return;

  try {
    const resp = await fetch("/system-health", { cache: "no-store" });
    const data = await resp.json();

    // CPU
    const cpuPct = data?.cpu?.percentUsed;
    piHealthCpu.textContent = Number.isFinite(cpuPct) ? `${cpuPct.toFixed(0)}%` : "---";
    piHealthCpu.className = `resource-value ${getResourceStatusClass(cpuPct)}`;
    setBarFill(piHealthCpuBar, cpuPct);

    // RAM - avec détails utilisé/max
    const ramPct = data?.memory?.percentUsed;
    const ramUsed = data?.memory?.usedKb;
    const ramTotal = data?.memory?.totalKb;
    piHealthRam.textContent = Number.isFinite(ramPct) ? `${ramPct.toFixed(0)}%` : "---";
    piHealthRam.className = `resource-value ${getResourceStatusClass(ramPct)}`;
    setBarFill(piHealthRamBar, ramPct);

    // Détails RAM: utilisé / total
    if (piHealthRamDetails) {
      if (Number.isFinite(ramUsed) && Number.isFinite(ramTotal)) {
        piHealthRamDetails.textContent = `${formatMemGb(ramUsed)} / ${formatMemGb(ramTotal)}`;
      } else {
        piHealthRamDetails.textContent = "";
      }
    }

    // Disk - avec détails utilisé/max
    const diskPct = data?.disk?.percentUsed;
    const diskAvail = data?.disk?.availableKb;
    piHealthDisk.textContent = Number.isFinite(diskPct) ? `${diskPct.toFixed(0)}%` : "---";
    piHealthDisk.className = `resource-value ${getResourceStatusClass(diskPct)}`;
    setBarFill(piHealthDiskBar, diskPct);

    // Détails disque: disponible
    if (piHealthDiskDetails) {
      if (Number.isFinite(diskAvail)) {
        piHealthDiskDetails.textContent = `${formatMemGb(diskAvail)} disponible`;
      } else {
        piHealthDiskDetails.textContent = "";
      }
    }

    // Température
    const temp = data?.temperature?.celsius;
    const tempStatus = data?.temperature?.status;
    if (Number.isFinite(temp)) {
      piHealthTemp.textContent = `${temp} °C`;
      piHealthTemp.className = `resource-value ${tempStatus === "ok" ? "ok" : tempStatus === "warning" ? "warn" : "bad"}`;
    } else {
      piHealthTemp.textContent = "---";
      piHealthTemp.className = "resource-value";
    }

    // Timestamp
    if (systemHealthLastUpdate) {
      systemHealthLastUpdate.textContent = new Date().toLocaleTimeString("fr-FR");
    }
  } catch (_e) {
    piHealthCpu.textContent = "---";
    piHealthRam.textContent = "---";
    piHealthDisk.textContent = "---";
    piHealthTemp.textContent = "---";
    piHealthCpu.className = "resource-value";
    piHealthRam.className = "resource-value";
    piHealthDisk.className = "resource-value";
    piHealthTemp.className = "resource-value";
    if (piHealthRamDetails) piHealthRamDetails.textContent = "";
    if (piHealthDiskDetails) piHealthDiskDetails.textContent = "";
    setBarFill(piHealthCpuBar, null);
    setBarFill(piHealthRamBar, null);
    setBarFill(piHealthDiskBar, null);
    if (systemHealthLastUpdate) systemHealthLastUpdate.textContent = "erreur";
  }
}

// refresh auto
setInterval(refreshSatelliteStatus, 1000);
refreshSatelliteStatus();
loadManagerConfig();
setInterval(refreshPiHealth, 5000);
refreshPiHealth();