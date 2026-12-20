"use strict";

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
const variableMode = document.getElementById("variableMode");
const variableUnit = document.getElementById("variableUnit");
const variableAddBtn = document.getElementById("variableAddBtn");
const variableCancelBtn = document.getElementById("variableCancelBtn");
const toolVariablesList = document.getElementById("toolVariablesList");
const toolVariablesEmpty = document.getElementById("toolVariablesEmpty");
const toolVariablesStatus = document.getElementById("toolVariablesStatus");
const toolVariablesSave = document.getElementById("toolVariablesSave");
const cadenceSeconds = document.getElementById("cadenceSeconds");

let declarationsRevision = null;
let declarationsFormatVersion = 1;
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
    const texts = [item.label ? `${item.label} (${item.key})` : item.key, item.source === "companion-variable" ? `Module : ${item.connectionLabel} → ${item.variableId}` : `Custom Variable : ${item.variableId}`, item.unit ? `${item.type} · ${item.unit}` : item.type, item.mode === "daily" ? "Quotidien" : "À chaque changement"];
    for (const text of texts) { const cell = document.createElement("td"); cell.textContent = text; row.append(cell); }
    const actions = document.createElement("td");
    const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Modifier";
    edit.onclick = () => { editingKey = item.key; variableKey.value = item.key; variableLabel.value = item.label || ""; variableSource.value = item.source === "companion-variable" ? "companion-expression" : item.source; syncSource(); internalExpression.value = variableSource.value === "companion-expression" ? `$(${item.connectionLabel}:${item.variableId})` : ""; connectionLabel.value = item.connectionLabel || ""; variableId.value = item.variableId; variableType.value = item.type; variableMode.value = item.mode || "on-change"; variableUnit.value = item.unit || ""; variableAddBtn.textContent = "Mettre à jour"; variableCancelBtn.hidden = false; };
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "button-danger"; remove.textContent = "Retirer";
    remove.onclick = () => { declarations = declarations.filter((value) => value.key !== item.key); renderVariables(); toolVariablesSave.disabled = false; setVariablesStatus("Modification non enregistrée", "is-warning"); };
    actions.append(edit, remove); row.append(actions); toolVariablesList.append(row);
  }
  toolVariablesEmpty.hidden = declarations.length > 0;
}
async function loadVariables() {
  try {
    const response = await fetch("/server-log/api/telemetry/v1/declarations"); const body = await response.json(); if (!response.ok) throw new Error();
    declarationsRevision = body.revision; declarationsFormatVersion = body.configuration.formatVersion; declarations = body.configuration.variables; cadenceSeconds.value = body.configuration.cadenceSeconds || 30; renderVariables(); setVariablesStatus(`${declarations.length} variable(s) déclarée(s)`, "is-ok");
  } catch (_error) { setVariablesStatus("Configuration indisponible", "is-critical"); }
}
async function saveVariables() {
  const cadence = Number(cadenceSeconds.value); if (!declarationsRevision || !Number.isInteger(cadence) || cadence < 1) return setVariablesStatus("Cadence invalide", "is-critical");
  toolVariablesSave.disabled = true;
  try {
    const configuration = declarationsFormatVersion === 2 ? { formatVersion: 2, variables: declarations } : { formatVersion: 1, cadenceSeconds: cadence, variables: declarations };
    const response = await fetch("/server-log/api/telemetry/v1/declarations", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: declarationsRevision, configuration }) });
    const body = await response.json(); if (response.status === 409) { await loadVariables(); return setVariablesStatus("Conflit : configuration rechargée", "is-warning"); } if (!response.ok) throw new Error();
    declarationsRevision = body.revision; declarations = body.configuration.variables; renderVariables(); setVariablesStatus("Enregistré", "is-ok");
  } catch (_error) { setVariablesStatus("Enregistrement refusé : vérifie les champs", "is-critical"); } finally { toolVariablesSave.disabled = false; }
}
variableSource.addEventListener("change", syncSource);
variableCancelBtn.addEventListener("click", resetVariableForm);
variableForm.addEventListener("submit", (event) => {
  event.preventDefault(); const item = { key: variableKey.value.trim(), source: variableSource.value, variableId: variableId.value.trim(), type: variableType.value, mode: variableMode.value }; const label = variableLabel.value.trim(); const unit = variableUnit.value.trim(); if (label) item.label = label; if (unit) item.unit = unit; if (item.source === "companion-expression") { const match = /^\$\(([^():]+):([^()\s]+)\)$/.exec(internalExpression.value.trim()); if (!match) return setVariablesStatus("Expression attendue : $(connexion:nom_variable)", "is-critical"); item.source = "companion-variable"; item.connectionLabel = match[1].trim(); item.variableId = match[2].trim(); } else if (item.source === "companion-variable") item.connectionLabel = connectionLabel.value.trim();
  if (declarations.some((value) => value.key === item.key && value.key !== editingKey)) return setVariablesStatus("Cette clé est déjà déclarée", "is-critical");
  declarations = editingKey ? declarations.map((value) => value.key === editingKey ? item : value) : [...declarations, item]; if (declarationsFormatVersion === 1) { declarations = declarations.map((value) => ({ ...value, mode: value.mode || "on-change" })); declarationsFormatVersion = 2; } renderVariables(); resetVariableForm(); toolVariablesSave.disabled = false; setVariablesStatus("Modification non enregistrée", "is-warning");
});
cadenceSeconds.addEventListener("input", () => { toolVariablesSave.disabled = false; });
toolVariablesSave.addEventListener("click", saveVariables);
syncSource();

const toolVariablesMonitor = createToolVariablesMonitorUi({ document, fetch });
loadVariables();
toolVariablesMonitor.refresh();
setInterval(() => toolVariablesMonitor.refresh(), 2000);
