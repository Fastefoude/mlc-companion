// Vérifications runtime des prérequis R-01/R-02/R-03 de la voie reboot.
// Elles sont évaluées au premier usage (getters), jamais au chargement : une
// preuve absente produit un refus fail-closed à code stable, sans exception.
const DURABLE_REPOSITORY_METHODS = Object.freeze([
  'resolveTargets',
  'saveDraft',
  'loadDraft',
  'confirm',
  'loadIntent',
  'claim',
  'markDispatched',
  'markExecutionUnknown',
  'recordBootEvidence',
  'recordBootEvidenceFromTelemetry',
])
// En dessous de cette borne, l'horloge est jugée non fiable (réinitialisation,
// image vierge, dérive grossière) et la voie reboot reste fermée.
const TRUSTED_CLOCK_FLOOR_MS = Date.UTC(2020, 0, 1)

function isFunction(value) { return typeof value === 'function' }
function safe(check) {
  try { return check() === true } catch { return false }
}

export function createRebootRuntimePrerequisites({
  clock = null,
  intentRepository = null,
  authorization = null,
} = {}) {
  return Object.freeze({
    // R-03 — horloge fiable : une date exploitable et postérieure à la borne.
    get clockAttested() {
      return safe(() => {
        const value = clock?.now?.()
        return value instanceof Date && Number.isFinite(value.getTime()) && value.getTime() >= TRUSTED_CLOCK_FLOOR_MS
      })
    },
    // R-02 — disponibilité du dépôt durable : toutes les transitions d'état
    // reboot sont exposées par le repository injecté.
    get nonceRegistryDurable() {
      return safe(() => DURABLE_REPOSITORY_METHODS.every((name) => isFunction(intentRepository?.[name])))
    },
    // R-01 — frontière privilégiée conforme identifiée et preuve post-boot
    // corrélable : le dépôt accepte les preuves et l'identité appareil est
    // vérifiable avant toute transition.
    get postBootEvidenceValidated() {
      return safe(() => isFunction(intentRepository?.recordBootEvidence)
        && isFunction(intentRepository?.recordBootEvidenceFromTelemetry)
        && isFunction(authorization?.verifyDevice))
    },
  })
}
