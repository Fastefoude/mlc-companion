const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/
const NONCE = /^[A-Za-z0-9_-]{16,160}$/
const FIELDS = 'deviceId,executionNonce,expiresAt,intentId,operationId,targetDigest'

function failure(code) {
  const error = new Error('Frontière reboot privilégiée indisponible.')
  error.code = code
  return error
}

function normalize(request, now) {
  if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).sort().join(',') !== FIELDS
    || !UUID.test(request.operationId) || !UUID.test(request.intentId) || !UUID.test(request.deviceId)
    || !NONCE.test(request.executionNonce) || !ISO_UTC.test(request.expiresAt) || !DIGEST.test(request.targetDigest)) throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
  const expiresAt = new Date(request.expiresAt)
  const reference = now()
  if (!(reference instanceof Date) || Number.isNaN(reference.getTime()) || Number.isNaN(expiresAt.getTime()) || expiresAt <= reference) throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
  return Object.freeze({ ...request })
}

/**
 * Contrat local fermé. Cette couche ne connaît ni shell ni argv ni chemin
 * système ; le câblage runtime reste interdit tant que R-01/R-02/R-03 manque.
 */
export function createRebootPrivilegedClient({ enabled = false, runtimePrerequisites = null, run = null, now = () => new Date() } = {}) {
  if (typeof enabled !== 'boolean' || (run !== null && typeof run !== 'function') || typeof now !== 'function') throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
  const runtimeReady = runtimePrerequisites?.clockAttested === true && runtimePrerequisites?.nonceRegistryDurable === true && runtimePrerequisites?.postBootEvidenceValidated === true
  return Object.freeze({
    async requestReboot(request) {
      if (!enabled) throw failure('MLC_AGENT_REBOOT_DISABLED')
      if (!runtimeReady) throw failure('MLC_AGENT_REBOOT_RUNTIME_NOT_ESTABLISHED')
      if (typeof run !== 'function') throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
      const normalized = normalize(request, now)
      const result = await run(normalized)
      if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).join(',') !== 'status' || result.status !== 'accepted') throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
      return Object.freeze({ status: 'accepted' })
    },
  })
}
