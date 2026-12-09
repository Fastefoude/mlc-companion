import { execFile } from 'node:child_process'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/
const NONCE = /^[A-Za-z0-9_-]{16,160}$/
const REQUEST_FIELDS = 'deviceId,executionNonce,expiresAt,intentId,operationId,targetDigest'
const OUTPUT_FIELDS = 'bootIdBefore,checkedAt,operationId,status'

export const REBOOTCTL_HELPER_PATH = '/usr/local/sbin/mlc-agent-rebootctl.mjs'
export const EXECUTOR_TIMEOUT_MS = 60_000
export const EXECUTOR_MAX_OUTPUT_BYTES = 16 * 1024

const ENV = Object.freeze({
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  LANG: 'C.UTF-8',
})

function failure() {
  const error = new Error('Exécution reboot privilégiée indisponible.')
  error.code = 'MLC_AGENT_REBOOT_EXECUTOR_UNAVAILABLE'
  return error
}

function defaultExec(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        reject(failure())
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

function normalize(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || Object.keys(request).sort().join(',') !== REQUEST_FIELDS) throw failure()
  const { operationId, intentId, deviceId, executionNonce, expiresAt, targetDigest } = request
  if (!UUID.test(operationId) || !UUID.test(intentId) || !UUID.test(deviceId)
    || !NONCE.test(executionNonce) || !ISO_UTC.test(expiresAt) || !DIGEST.test(targetDigest)) throw failure()
  return Object.freeze({ operationId, intentId, deviceId, targetDigest, expiresAt })
}

function parseHelperOutput(stdout, operationId) {
  if (typeof stdout !== 'string' || stdout.length === 0 || stdout.length > EXECUTOR_MAX_OUTPUT_BYTES) throw failure()
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw failure()
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || Object.keys(parsed).sort().join(',') !== OUTPUT_FIELDS) throw failure()
  if (parsed.status !== 'ok' || parsed.operationId !== operationId) throw failure()
  if (typeof parsed.bootIdBefore !== 'string' || !UUID.test(parsed.bootIdBefore)) throw failure()
  if (typeof parsed.checkedAt !== 'string' || !ISO_UTC.test(parsed.checkedAt)) throw failure()
  if (Number.isNaN(Date.parse(parsed.checkedAt))) throw failure()
  return Object.freeze({ status: 'accepted' })
}

/**
 * Porte d'exécution de la frontière reboot. Elle ne décide rien : elle traduit
 * une requête déjà normalisée en un argv figé pour le helper root et valide sa
 * sortie bornée. Aucun shell, aucun argument libre, aucun code de retour brut
 * transmis à l'appelant.
 *
 * La cible liée (`--device-id`, `--target-digest`) accompagne l'ordre jusqu'au
 * helper : le deviceId et le digest de sélection ne sont plus perdus à la
 * frontière, et l'ordre atomique les consigne avec boot_before.
 */
export function createRebootExecutor({
  exec = defaultExec,
  helperPath = REBOOTCTL_HELPER_PATH,
  timeoutMs = EXECUTOR_TIMEOUT_MS,
  maxBuffer = EXECUTOR_MAX_OUTPUT_BYTES,
} = {}) {
  if (typeof exec !== 'function'
    || typeof helperPath !== 'string' || !helperPath.startsWith('/')
    || !Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 300_000
    || !Number.isInteger(maxBuffer) || maxBuffer <= 0 || maxBuffer > 1024 * 1024) throw failure()

  return Object.freeze({
    async run(request) {
      const normalized = normalize(request)
      let outcome
      try {
        outcome = await exec(helperPath, [
          'reboot',
          '--operation-id', normalized.operationId,
          '--intent-id', normalized.intentId,
          '--expires-at', normalized.expiresAt,
          '--device-id', normalized.deviceId,
          '--target-digest', normalized.targetDigest,
        ], {
          shell: false,
          timeout: timeoutMs,
          maxBuffer,
          windowsHide: true,
          env: { ...ENV },
        })
      } catch {
        throw failure()
      }
      return parseHelperOutput(outcome?.stdout, normalized.operationId)
    },
  })
}
