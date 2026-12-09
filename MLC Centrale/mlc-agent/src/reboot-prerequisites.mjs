import fs from 'node:fs'
import path from 'node:path'

const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'
const OPERATIONS_DIRECTORY = '/var/lib/mlc-agent/operations'
const BOOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CLOCK_FLOOR_MS = Date.UTC(2020, 0, 1, 0, 0, 0)

function readBootIdFromKernel() {
  return fs.readFileSync(BOOT_ID_PATH, 'utf8').trim()
}

/**
 * Sonde d'écriture atomique : le registre de nonces (répertoire d'état des
 * opérations) doit exister, être un répertoire et accepter un fichier exclusif
 * immédiatement supprimé. Aucune donnée métier n'est écrite.
 */
function probeOperationsDirectory(directory = OPERATIONS_DIRECTORY) {
  const probe = path.join(directory, `.reboot-probe-${process.pid}-${Date.now()}`)
  let descriptor = null
  try {
    const metadata = fs.statSync(directory)
    if (!metadata.isDirectory()) return false
    descriptor = fs.openSync(probe, 'wx', 0o600)
    return true
  } catch {
    return false
  } finally {
    if (descriptor !== null) {
      try { fs.closeSync(descriptor) } catch {}
      try { fs.unlinkSync(probe) } catch {}
    }
  }
}

function safeBoolean(read) {
  try {
    return read() === true
  } catch {
    return false
  }
}

/**
 * Prérequis R-01/R-02/R-03 du plan reboot, calculés à la composition du runtime.
 *
 * Chaque getter est fermé en cas d'échec : une sonde qui lève, une horloge
 * invalide ou une identité de boot illisible ne produit jamais `true`. Les
 * lectures sont synchrones et bornées (un fichier kernel, une sonde d'écriture
 * exclusive) : elles ont lieu une fois, au démarrage de l'agent, comme la
 * lecture de `agent.json`.
 *
 * `readTelemetryBootId` fournit la baseline déjà publiée. Une baseline absente
 * (`null`) n'est pas une divergence : la télémétrie est publiée à chaque cycle
 * depuis la même identité de boot. Une baseline présente mais différente est un
 * refus : l'agent ne peut pas prouver sur quel démarrage il opère.
 */
export function createRebootPrerequisites({
  now = () => new Date(),
  readBootId = readBootIdFromKernel,
  probeStateDirectory = probeOperationsDirectory,
  readTelemetryBootId = () => null,
} = {}) {
  if (typeof now !== 'function' || typeof readBootId !== 'function'
    || typeof probeStateDirectory !== 'function' || typeof readTelemetryBootId !== 'function') {
    throw new TypeError('Dépendances des prérequis reboot invalides.')
  }

  const clockAttested = () => {
    try {
      const reference = now()
      return reference instanceof Date
        && !Number.isNaN(reference.getTime())
        && reference.getTime() >= CLOCK_FLOOR_MS
    } catch {
      return false
    }
  }

  const postBootEvidenceValidated = () => {
    try {
      const bootId = readBootId()
      if (typeof bootId !== 'string' || !BOOT_ID.test(bootId)) return false
      const telemetryBootId = readTelemetryBootId()
      if (telemetryBootId === null || telemetryBootId === undefined) return true
      if (typeof telemetryBootId !== 'string' || !BOOT_ID.test(telemetryBootId)) return false
      return telemetryBootId.toLowerCase() === bootId.toLowerCase()
    } catch {
      return false
    }
  }

  return Object.freeze({
    get clockAttested() { return clockAttested() },
    get nonceRegistryDurable() { return safeBoolean(() => probeStateDirectory() === true) },
    get postBootEvidenceValidated() { return postBootEvidenceValidated() },
  })
}

export const REBOOT_PREREQUISITES = Object.freeze({
  BOOT_ID_PATH,
  OPERATIONS_DIRECTORY,
  CLOCK_FLOOR_MS,
})
