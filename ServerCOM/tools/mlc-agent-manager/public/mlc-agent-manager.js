"use strict";

const elements = {
  badge: document.getElementById("statusBadge"),
  enabled: document.getElementById("enabledValue"),
  centralUrl: document.getElementById("centralUrlValue"),
  deviceId: document.getElementById("deviceIdValue"),
  revision: document.getElementById("revisionValue"),
  message: document.getElementById("message"),
  refresh: document.getElementById("refreshButton"),
  form: document.getElementById("configurationForm"),
  enabledInput: document.getElementById("enabledInput"),
  centralUrlInput: document.getElementById("centralUrlInput"),
  save: document.getElementById("saveButton"),
  enrollmentForm: document.getElementById("enrollmentForm"),
  enrollmentHost: document.getElementById("enrollmentHostInput"),
  enrollmentPort: document.getElementById("enrollmentPortInput"),
  enrollmentCode: document.getElementById("enrollmentCodeInput"),
  enrollmentButton: document.getElementById("enrollmentButton"),
  enrollmentMessage: document.getElementById("enrollmentMessage"),
};

let currentProjection = null;

function setBadge(label, state) {
  elements.badge.textContent = label;
  elements.badge.className = `badge badge-${state}`;
}

function setBusy(busy) {
  elements.refresh.disabled = busy;
  elements.save.disabled = busy || currentProjection === null;
}

function resetProjection() {
  currentProjection = null;
  elements.enabled.textContent = "—";
  elements.centralUrl.textContent = "—";
  elements.deviceId.textContent = "—";
  elements.revision.textContent = "—";
  elements.enabledInput.checked = false;
  elements.centralUrlInput.value = "";
  elements.save.disabled = true;
}

function renderProjection(projection) {
  const configuration = projection?.configuration;
  const device = configuration?.device;
  if (!configuration || typeof configuration.enabled !== "boolean"
    || typeof configuration?.central?.baseUrl !== "string"
    || !(device === null || (typeof device === "object" && typeof device?.publicId === "string"))
    || !/^[a-f0-9]{64}$/.test(projection?.revision || "")) {
    throw new Error("MLC_AGENT_CONFIG_UNAVAILABLE");
  }
  currentProjection = projection;
  elements.enabled.textContent = configuration.enabled ? "Activé" : "Désactivé";
  elements.enabled.className = configuration.enabled ? "value value-ok" : "value value-muted";
  elements.centralUrl.textContent = configuration.central.baseUrl;
  elements.deviceId.textContent = device === null ? "—" : device.publicId;
  elements.revision.textContent = projection.revision;
  elements.enabledInput.checked = configuration.enabled;
  elements.centralUrlInput.value = configuration.central.baseUrl;
  elements.save.disabled = false;
}

async function refreshProjection() {
  setBusy(true);
  elements.message.textContent = "Lecture de la projection…";
  setBadge("Actualisation", "muted");
  try {
    const response = await fetch("config", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok || body?.ok !== true) throw new Error(body?.error?.code || "MLC_AGENT_CONFIG_UNAVAILABLE");
    renderProjection(body.projection);
    elements.message.textContent = "Projection mise à jour.";
    setBadge("Disponible", "ok");
  } catch (_error) {
    resetProjection();
    elements.message.textContent = "Projection indisponible. Vérifier le service local et ses prérequis.";
    setBadge("Indisponible", "bad");
  } finally {
    setBusy(false);
  }
}

async function saveConfiguration(event) {
  event.preventDefault();
  if (!currentProjection) return;
  const mutation = {
    expectedRevision: currentProjection.revision,
    configuration: {
      enabled: elements.enabledInput.checked,
      central: { baseUrl: elements.centralUrlInput.value.trim() },
    },
  };
  if (!window.confirm("Enregistrer cette configuration non secrète ? Cette action ne redémarre pas l’agent.")) return;

  setBusy(true);
  elements.message.textContent = "Enregistrement de la configuration…";
  setBadge("Enregistrement", "muted");
  try {
    const response = await fetch("config", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(mutation),
    });
    const body = await response.json();
    if (response.status === 409 && body?.error?.code === "MLC_AGENT_CONFIG_CONFLICT") {
      elements.message.textContent = "La configuration a changé ailleurs. Actualiser avant de recommencer.";
      setBadge("Conflit", "bad");
      return;
    }
    if (!response.ok || body?.ok !== true) throw new Error(body?.error?.code || "MLC_AGENT_CONFIG_UNAVAILABLE");
    renderProjection(body.projection);
    elements.message.textContent = "Configuration enregistrée.";
    setBadge("Disponible", "ok");
  } catch (_error) {
    elements.message.textContent = "Enregistrement indisponible. La projection affichée n’a pas été modifiée.";
    setBadge("Indisponible", "bad");
  } finally {
    setBusy(false);
  }
}

/** Extrait l'hôte et le port embarqués dans un code d'enrôlement `mlc1.…`. */
function decodeEnrollmentTarget(code) {
  if (!/^mlc1\.[A-Za-z0-9_-]+$/.test(code)) return null;
  try {
    const base64 = code.slice(5).replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof payload?.u !== "string") return null;
    const url = new URL(payload.u);
    return { host: url.hostname, port: url.port === "" ? 443 : Number(url.port) };
  } catch (_error) {
    return null;
  }
}

const ENROLLMENT_MESSAGES = {
  MLC_AGENT_ENROLLMENT_CODE_INVALID: "Code d’enrôlement invalide ou incomplet.",
  MLC_AGENT_ENROLLMENT_HOST_INVALID: "Adresse IP ou port invalide.",
  MLC_AGENT_BOOTSTRAP_PRESENT: "Une invitation est déjà déposée : confirmer son remplacement pour installer la nouvelle.",
  MLC_AGENT_ALREADY_ENROLLED: "Cet agent est déjà enrôlé : confirmer le remplacement détruira son identité.",
  MLC_AGENT_CONFIG_CONFLICT: "La configuration a changé ailleurs. Actualiser puis recommencer.",
};

/**
 * Message de confirmation détaillant EXACTEMENT ce qui sera détruit.
 * L'opérateur doit voir la perte d'identité et la connexion à l'ancien Central
 * avant toute suppression : aucun écrasement n'est silencieux.
 */
function describeDestruction(errorCode) {
  const central = currentProjection?.configuration?.central?.baseUrl;
  const device = currentProjection?.configuration?.device;
  const deviceLabel = device && typeof device.publicId === "string" ? ` (appareil ${device.publicId})` : "";
  if (errorCode === "MLC_AGENT_ALREADY_ENROLLED") {
    return [
      "⚠ Cet agent est déjà enrôlé. Poursuivre SUPPRIMERA DÉFINITIVEMENT son identité :",
      "• certificats et clés privées d’identité de l’appareil (/var/lib/mlc-agent/identity)",
      "• l’invitation éventuellement en attente (/var/lib/mlc-agent/bootstrap.json)",
      `• la connexion à l’ancien Central${central ? ` ${central}` : ""}${deviceLabel} sera définitivement perdue`,
      "Une révocation côté ancien Central sera nécessaire.",
      "La nouvelle invitation sera ensuite installée et mlc-agent.service redémarré.",
      "Confirmer le remplacement ?",
    ].join("\n");
  }
  return [
    "⚠ Une invitation d’enrôlement est déjà déposée. Poursuivre SUPPRIMERA cette invitation existante :",
    "• /var/lib/mlc-agent/bootstrap.json (jeton d’invitation non consommé)",
    "• l’identité de l’appareil si elle existe (/var/lib/mlc-agent/identity : certificats et clés)",
    "La nouvelle invitation sera ensuite installée et mlc-agent.service redémarré.",
    "Confirmer le remplacement ?",
  ].join("\n");
}

async function postBootstrap(payload) {
  const response = await fetch("bootstrap", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  return { response, body };
}

async function installEnrollment(event) {
  event.preventDefault();
  const host = elements.enrollmentHost.value.trim();
  const port = Number(elements.enrollmentPort.value);
  const code = elements.enrollmentCode.value.trim();
  if (!host || !code || !Number.isInteger(port)) return;

  elements.enrollmentButton.disabled = true;
  elements.enrollmentMessage.textContent = "Installation de l’invitation…";
  try {
    let { response, body } = await postBootstrap({ host, port, code });
    let replaced = [];

    if (!response.ok || body?.ok !== true) {
      const errorCode = body?.error?.code;
      const removable = errorCode === "MLC_AGENT_BOOTSTRAP_PRESENT" || errorCode === "MLC_AGENT_ALREADY_ENROLLED";
      if (response.status === 409 && removable) {
        // Confirmation explicite : détail des destructions, puis second POST confirmé.
        if (!window.confirm(describeDestruction(errorCode))) {
          elements.enrollmentMessage.textContent = "Remplacement annulé : aucun état existant n’a été supprimé.";
          return;
        }
        elements.enrollmentMessage.textContent = "Suppression de l’ancien état et installation de la nouvelle invitation…";
        ({ response, body } = await postBootstrap({ host, port, code, confirm: true }));
        replaced = Array.isArray(body?.replaced) ? body.replaced : [];
      }
      if (!response.ok || body?.ok !== true) {
        const finalCode = body?.error?.code || "MLC_AGENT_CONFIG_UNAVAILABLE";
        elements.enrollmentMessage.textContent = ENROLLMENT_MESSAGES[finalCode]
          || "Installation refusée par le service local.";
        return;
      }
    }

    renderProjection(body.projection);
    elements.enrollmentCode.value = "";
    // Consommation immédiate : plus besoin de shell, le helper redémarre l'agent.
    let restarted = false;
    try {
      const restart = await fetch("agent/restart", { method: "POST" });
      restarted = restart.ok;
    } catch (_restartError) {
      restarted = false;
    }
    const prefix = replaced.length > 0
      ? "Ancien état supprimé, nouvelle invitation installée"
      : "Invitation installée";
    const rebootStatus = body.rebootChannelRequested === true
      ? "Demande de canal reboot déposée dans l’invitation. La disponibilité du canal n’est pas confirmée par Centrale."
      : body.rebootChannelRequested === false
        ? "Aucun canal reboot n’a été demandé : aucune IPv4 externe n’était disponible. La disponibilité du canal n’est pas confirmée par Centrale."
        : "État du canal reboot non disponible. La disponibilité du canal n’est pas confirmée par Centrale.";
    elements.enrollmentMessage.textContent = restarted
      ? `${prefix}, agent activé et redémarré. ${rebootStatus} L’enrôlement se déroule maintenant.`
      : `${prefix} et agent activé. ${rebootStatus} Redémarrage indisponible : redémarrer mlc-agent.service manuellement.`;
  } catch (_error) {
    elements.enrollmentMessage.textContent = "Service local indisponible : vérifier /etc/mlc-agent/agent.json et le helper privilégié.";
  } finally {
    elements.enrollmentButton.disabled = false;
  }
}

// Le code porte déjà l'adresse : on la préremplit pour éviter une saisie divergente.
elements.enrollmentCode.addEventListener("input", () => {
  const target = decodeEnrollmentTarget(elements.enrollmentCode.value.trim());
  if (!target) return;
  if (elements.enrollmentHost.value.trim() === "") elements.enrollmentHost.value = target.host;
  if (elements.enrollmentPort.value === "" || elements.enrollmentPort.value === "8780") {
    elements.enrollmentPort.value = String(target.port);
  }
});
elements.enrollmentForm.addEventListener("submit", installEnrollment);

elements.refresh.addEventListener("click", refreshProjection);
elements.form.addEventListener("submit", saveConfiguration);
void refreshProjection();
