const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DIGEST = /^[0-9a-f]{64}$/
const KEY = /^[A-Za-z0-9._-]{1,160}$/

function refusal(code) { return Object.freeze({ error: Object.freeze({ code, safe: true }) }) }
function ready(enabled, prerequisites) {
  return enabled === true && prerequisites?.clockAttested === true
    && prerequisites?.nonceRegistryDurable === true && prerequisites?.postBootEvidenceValidated === true
}
function validDate(value) { return value instanceof Date && Number.isFinite(value.getTime()) }

/**
 * Composition locale de la voie reboot. Tous les effets restent des ports
 * injectés; la composition standard la garde désactivée.
 */
export function createRebootDedicatedFlow({
  enabled = false,
  runtimePrerequisites = null,
  clock = null,
  intentRepository = null,
  intentService = null,
  authorization = null,
  csrfVerifier = null,
  agentTransport = null,
  privilegedRebootPort = null,
} = {}) {
  const gate = () => enabled !== true ? refusal('feature-disabled')
    : ready(enabled, runtimePrerequisites) ? null : refusal('reboot-runtime-not-established')
  const usable = () => intentRepository && authorization && csrfVerifier && agentTransport && privilegedRebootPort
  const csrf = async (sessionId, csrfToken, route) => (await csrfVerifier?.verify?.({ sessionId, token: csrfToken, route }))?.ok === true
  const now = () => {
    const value = clock?.now?.()
    return validDate(value) ? value : null
  }

  return Object.freeze({
    async select({ actorId, sessionId, csrfToken, idempotencyKey, deviceIds } = {}) {
      const stopped = gate(); if (stopped) return stopped
      if (!usable() || typeof actorId !== 'string' || !KEY.test(idempotencyKey) || !Array.isArray(deviceIds) || deviceIds.length === 0 || new Set(deviceIds).size !== deviceIds.length || !deviceIds.every((id) => UUID.test(id))) return refusal('authorization-denied')
      if (!(await csrf(sessionId, csrfToken, 'create'))) return refusal('csrf-invalid')
      if (intentService && typeof intentService.createDraft === 'function') {
        return intentService.createDraft({ actor: actorId, idempotencyKey, body: { deviceIds } })
      }
      const evaluated = await authorization.evaluateReboot({ actorId, deviceIds })
      if (!Array.isArray(evaluated?.allowed) || !Array.isArray(evaluated?.rejected) || evaluated.allowed.length === 0) return refusal('authorization-denied')
      return intentRepository.createDraft({ actorId, idempotencyKey, targets: evaluated.allowed, rejectedTargets: evaluated.rejected })
    },

    async confirm({ actorId, sessionId, csrfToken, idempotencyKey, intentId, targetDigest } = {}) {
      const stopped = gate(); if (stopped) return stopped
      if (!usable() || typeof actorId !== 'string' || !KEY.test(idempotencyKey) || !UUID.test(intentId) || !DIGEST.test(targetDigest)) return refusal('target-digest-mismatch')
      if (!(await csrf(sessionId, csrfToken, 'confirm'))) return refusal('csrf-invalid')
      if (intentService && typeof intentService.confirm === 'function') {
        return intentService.confirm({ actor: actorId, idempotencyKey, intentId, body: { targetDigest } })
      }
      const instant = now(); if (!instant) return refusal('clock-untrusted')
      return intentRepository.confirm({ actorId, idempotencyKey, intentId, targetDigest, now: instant })
    },

    async poll({ deviceId } = {}) {
      const stopped = gate(); if (stopped) return stopped
      const instant = now(); if (!usable() || !UUID.test(deviceId) || !instant) return refusal('clock-untrusted')
      if ((await authorization.verifyDevice?.({ deviceId })) !== true) return refusal('device-identity-mismatch')
      const claimed = await intentRepository.claim({ deviceId, now: instant })
      if (!claimed || claimed.error) return claimed ?? refusal('reboot-conflict-active')
      if (!UUID.test(claimed.operationId) || !UUID.test(claimed.intentId) || claimed.deviceId !== deviceId
        || typeof claimed.executionNonce !== 'string' || !DIGEST.test(claimed.targetDigest) || typeof claimed.expiresAt !== 'string') return refusal('envelope-invalid')
      return Object.freeze({
        operationId: claimed.operationId,
        lease: Object.freeze({ expiresAt: claimed.expiresAt }),
        adapter: 'companion-runtime',
        action: 'reboot',
        reboot: Object.freeze({ intentId: claimed.intentId, deviceId, executionNonce: claimed.executionNonce, expiresAt: claimed.expiresAt, targetDigest: claimed.targetDigest }),
      })
    },

    async dispatch({ deviceId } = {}) {
      const stopped = gate(); if (stopped) return stopped
      const instant = now(); if (!usable() || !UUID.test(deviceId) || !instant) return refusal('clock-untrusted')
      if ((await authorization.verifyDevice?.({ deviceId })) !== true) return refusal('device-identity-mismatch')
      const envelope = await intentRepository.claim({ deviceId, now: instant })
      if (!envelope || envelope.error) return envelope ?? refusal('reboot-conflict-active')
      const transport = await agentTransport.deliverReboot(Object.freeze({ ...envelope }))
      if (transport?.kind !== 'claimed' || transport.operationId !== envelope.operationId) return intentRepository.markFailedBeforeDispatch({ intentId: envelope.intentId, operationId: envelope.operationId, code: transport?.code ?? 'transport-disabled' })
      const privileged = await privilegedRebootPort.requestReboot(Object.freeze({ ...envelope }))
      if (privileged?.kind !== 'accepted') return intentRepository.markFailedBeforeDispatch({ intentId: envelope.intentId, operationId: envelope.operationId, code: privileged?.code ?? 'privileged-action-disabled' })
      return intentRepository.markDispatched({ intentId: envelope.intentId, operationId: envelope.operationId })
    },

    async acceptDispatchReport({ deviceId, operationId } = {}) {
      const stopped = gate(); if (stopped) return stopped
      const instant = now(); if (!usable() || !UUID.test(deviceId) || !UUID.test(operationId) || !instant) return refusal('reboot-dispatch-invalid')
      if ((await authorization.verifyDevice?.({ deviceId })) !== true) return refusal('device-identity-mismatch')
      const recorded = await intentRepository.markDispatched({ deviceId, operationId, dispatchedAt: instant.toISOString() })
      return recorded ?? refusal('reboot-dispatch-invalid')
    },

    async acceptExecutionUnknown({ deviceId, operationId } = {}) {
      const stopped = gate(); if (stopped) return stopped
      const instant = now(); if (!usable() || !UUID.test(deviceId) || !UUID.test(operationId) || !instant) return refusal('reboot-dispatch-invalid')
      if ((await authorization.verifyDevice?.({ deviceId })) !== true) return refusal('device-identity-mismatch')
      const recorded = await intentRepository.markExecutionUnknown({ deviceId, operationId, reportedAt: instant.toISOString() })
      return recorded ?? refusal('reboot-dispatch-invalid')
    },
    async acceptPostBootReport({ deviceId, bootId, bootedAt, rebootEvidence } = {}) {
      const stopped = gate(); if (stopped) return stopped
      if (!usable() || !UUID.test(deviceId) || typeof bootId !== 'string' || bootId.length === 0 || typeof bootedAt !== 'string' || !UUID.test(rebootEvidence?.operationId)) return refusal('post-boot-evidence-invalid')
      if ((await authorization.verifyDevice?.({ deviceId })) !== true) return refusal('device-identity-mismatch')
      return intentRepository.recordBootEvidence({ deviceId, operationId: rebootEvidence.operationId, bootId, bootedAt })
    },

    async acceptTelemetryBootReport({ deviceId, bootId, bootedAt } = {}) {
      const stopped = gate(); if (stopped) return stopped
      // La télémétrie arrive déjà authentifiée par mTLS : cette voie ne dépend
      // que du repository de corrélation, jamais des ports de commande admin.
      if (!intentRepository || typeof intentRepository.recordBootEvidenceFromTelemetry !== 'function'
        || !UUID.test(deviceId) || typeof bootId !== 'string' || bootId.length === 0 || bootId.length > 512
        || typeof bootedAt !== 'string' || !Number.isFinite(Date.parse(bootedAt))) return refusal('post-boot-evidence-invalid')
      if (authorization && (await authorization.verifyDevice?.({ deviceId })) !== true) return refusal('device-identity-mismatch')
      return intentRepository.recordBootEvidenceFromTelemetry({ deviceId, bootId, bootedAt })
    },

    async status({ actorId, intentId } = {}) {
      const stopped = gate(); if (stopped) return stopped
      if (typeof actorId !== 'string' || !UUID.test(intentId)) return refusal('authorization-denied')
      if (intentService && typeof intentService.getStatus === 'function') return intentService.getStatus({ actor: actorId, intentId })
      return intentRepository.getStatus({ actorId, intentId })
    },
  })
}
