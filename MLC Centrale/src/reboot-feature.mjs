import { createHash, randomUUID } from 'node:crypto'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KEY = /^[A-Za-z0-9._-]{1,160}$/
const FIVE_MINUTES = 300_000

function refusal(code) { return Object.freeze({ error: Object.freeze({ code, safe: true }) }) }
function isRuntimeReady(enabled, runtimePrerequisites) {
  return enabled === true && runtimePrerequisites?.clockAttested === true && runtimePrerequisites?.nonceRegistryDurable === true && runtimePrerequisites?.postBootEvidenceValidated === true
}
function validDate(value) { return value instanceof Date && Number.isFinite(value.getTime()) }
function digest(intentId, targets) {
  return createHash('sha256').update(JSON.stringify({ intentId, deviceIds: targets.map(({ deviceId }) => deviceId).sort() })).digest('hex')
}
function publicResult(target) {
  return Object.freeze({ deviceId: target.deviceId, operationId: target.operationId, state: target.state, failure: target.failure ?? null, evidence: target.evidence ?? null })
}
function summary(intent) {
  const results = intent.targets.map(publicResult)
  const counts = { confirmedCount: 0, pendingCount: 0, expiredCount: 0, unconfirmedCount: 0, unknownCount: 0, failedCount: 0 }
  for (const result of results) {
    if (result.state === 'confirmed') counts.confirmedCount += 1
    else if (result.state === 'expired') counts.expiredCount += 1
    else if (result.state === 'unconfirmed') counts.unconfirmedCount += 1
    else if (result.state === 'execution-unknown') counts.unknownCount += 1
    else if (result.state === 'failed-before-dispatch') counts.failedCount += 1
    else counts.pendingCount += 1
  }
  return Object.freeze({ intentId: intent.intentId, state: intent.state, results, ...counts })
}

/** A deterministic in-memory transactional double; it never schedules, connects, or executes. */
export function createInMemoryRebootIntentRepository({ createId = randomUUID } = {}) {
  const intents = new Map()
  const requestKeys = new Map()
  const confirmKeys = new Map()
  const transactions = new Set()
  const keyOf = (actorId, key) => `${actorId}:${key}`
  const fail = (code) => ({ error: { code, safe: true } })
  return Object.freeze({
    async createDraft({ actorId, idempotencyKey, targets, rejectedTargets }) {
      const existing = requestKeys.get(keyOf(actorId, idempotencyKey))
      const fingerprint = JSON.stringify({ targets: targets.map(({ deviceId }) => deviceId), rejectedTargets })
      if (existing) return existing.fingerprint === fingerprint ? intents.get(existing.intentId).draft : fail('idempotency-conflict')
      const intentId = createId()
      if (!UUID.test(intentId)) return fail('clock-untrusted')
      const frozenTargets = targets.map((target) => ({ ...target, state: 'draft', operationId: null, executionNonce: null, failure: null, evidence: null }))
      const draft = Object.freeze({ intentId, state: 'draft', targets: frozenTargets.map(({ deviceId, devicePublicId, displayName }) => ({ deviceId, devicePublicId, displayName, status: 'ready' })), rejectedTargets, targetDigest: digest(intentId, frozenTargets) })
      const intent = { intentId, actorId, state: 'draft', targets: frozenTargets, rejectedTargets, targetDigest: draft.targetDigest, draft }
      intents.set(intentId, intent)
      requestKeys.set(keyOf(actorId, idempotencyKey), { fingerprint, intentId })
      return draft
    },
    async confirm({ actorId, idempotencyKey, intentId, targetDigest, now }) {
      const intent = intents.get(intentId)
      if (!intent || intent.actorId !== actorId || intent.state !== 'draft' || intent.targetDigest !== targetDigest || !validDate(now)) return fail('target-digest-mismatch')
      const existing = confirmKeys.get(keyOf(actorId, idempotencyKey))
      const fingerprint = `${intentId}:${targetDigest}`
      if (existing) return existing.fingerprint === fingerprint ? summary(intents.get(existing.intentId)) : fail('idempotency-conflict')
      if (transactions.has(intentId)) return fail('reboot-conflict-active')
      transactions.add(intentId)
      try {
        // Build and validate the complete transition before changing the draft.
        // A rejected confirmation must leave no observable operation or nonce.
        const confirmedAt = now.toISOString()
        const expiresAt = new Date(now.getTime() + FIVE_MINUTES).toISOString()
        const targets = intent.targets.map((target) => ({ ...target, state: 'queued', operationId: createId(), executionNonce: createId() }))
        if (targets.some(({ operationId, executionNonce }) => !UUID.test(operationId) || !UUID.test(executionNonce))) throw new Error('id generation')
        intent.confirmedAt = confirmedAt
        intent.expiresAt = expiresAt
        intent.state = 'accepted'
        intent.targets = targets
        confirmKeys.set(keyOf(actorId, idempotencyKey), { fingerprint, intentId })
        return Object.freeze({ ...summary(intent), confirmedAt: intent.confirmedAt, expiresAt: intent.expiresAt, targetDigest: intent.targetDigest })
      } catch {
        return fail('clock-untrusted')
      } finally { transactions.delete(intentId) }
    },
    async claim({ deviceId, now }) {
      if (!validDate(now)) return fail('clock-untrusted')
      for (const intent of intents.values()) {
        const target = intent.targets.find((candidate) => candidate.deviceId === deviceId && candidate.state === 'queued')
        if (!target) continue
        if (new Date(intent.expiresAt).getTime() <= now.getTime()) { target.state = 'expired'; target.failure = { code: 'intent-expired' }; return fail('intent-expired') }
        target.state = 'claimed'
        return Object.freeze({ intentId: intent.intentId, operationId: target.operationId, deviceId, executionNonce: target.executionNonce, expiresAt: intent.expiresAt, targetDigest: intent.targetDigest })
      }
      for (const intent of intents.values()) {
        const target = intent.targets.find((candidate) => candidate.deviceId === deviceId && ['claimed', 'dispatched', 'execution-unknown'].includes(candidate.state))
        if (target) return fail('nonce-already-consumed')
      }
      return fail('reboot-conflict-active')
    },
    async markDispatched({ intentId, operationId }) {
      const intent = intents.get(intentId); const target = intent?.targets.find((candidate) => candidate.operationId === operationId)
      if (!target || target.state !== 'claimed') return fail('nonce-already-consumed')
      target.state = 'dispatched'; target.executionNonce = null
      return publicResult(target)
    },
    async markFailedBeforeDispatch({ intentId, operationId, code }) {
      const intent = intents.get(intentId); const target = intent?.targets.find((candidate) => candidate.operationId === operationId)
      if (!target) return fail('envelope-invalid')
      target.state = 'failed-before-dispatch'; target.failure = { code }; return publicResult(target)
    },
    async recordBootEvidence({ deviceId, bootId, bootedAt, rebootEvidence }) {
      const operationId = rebootEvidence?.operationId
      if (!UUID.test(operationId) || typeof bootId !== 'string' || bootId.length < 1 || typeof bootedAt !== 'string' || !Number.isFinite(Date.parse(bootedAt))) return fail('post-boot-evidence-invalid')
      for (const intent of intents.values()) {
        const target = intent.targets.find((candidate) => candidate.deviceId === deviceId && candidate.operationId === operationId)
        if (!target || !['dispatched', 'unconfirmed'].includes(target.state)
          || target.bootId === bootId
          || Date.parse(bootedAt) < Date.parse(intent.confirmedAt)
          || Date.parse(bootedAt) >= Date.parse(intent.expiresAt)) return fail('post-boot-evidence-invalid')
        target.state = 'confirmed'; target.evidence = { operationId, bootIdChanged: true, observedAt: bootedAt }
        return publicResult(target)
      }
      return fail('post-boot-evidence-invalid')
    },
    async getStatus({ actorId, intentId }) { const intent = intents.get(intentId); return intent && intent.actorId === actorId ? summary(intent) : null },
  })
}

export function createRebootFeature({ enabled = false, runtimePrerequisites, clock, intentRepository, authorization, csrfVerifier, agentTransport, privilegedRebootPort, evidenceSink } = {}) {
  const gate = () => enabled !== true ? refusal('feature-disabled') : isRuntimeReady(enabled, runtimePrerequisites) ? null : refusal('reboot-runtime-not-established')
  const now = () => { const value = clock?.now?.(); return validDate(value) ? value : null }
  const csrf = async (sessionId, csrfToken, route) => (await csrfVerifier?.verify?.({ sessionId, token: csrfToken, route }))?.ok === true
  const usable = () => intentRepository && authorization && csrfVerifier && agentTransport && privilegedRebootPort && evidenceSink
  return Object.freeze({
    async createDraft({ actorId, sessionId, csrfToken, idempotencyKey, deviceIds } = {}) {
      const stopped = gate(); if (stopped) return stopped
      if (!usable() || !KEY.test(idempotencyKey) || !Array.isArray(deviceIds) || deviceIds.length < 1 || new Set(deviceIds).size !== deviceIds.length || !deviceIds.every((id) => UUID.test(id))) return refusal('authorization-denied')
      if (!(await csrf(sessionId, csrfToken, 'create'))) return refusal('csrf-invalid')
      const evaluated = await authorization.evaluateReboot({ actorId, deviceIds })
      if (!Array.isArray(evaluated?.allowed) || !Array.isArray(evaluated?.rejected) || evaluated.allowed.length === 0) return refusal('authorization-denied')
      return intentRepository.createDraft({ actorId, idempotencyKey, targets: evaluated.allowed, rejectedTargets: evaluated.rejected })
    },
    async confirm({ actorId, sessionId, csrfToken, idempotencyKey, intentId, targetDigest } = {}) {
      const stopped = gate(); if (stopped) return stopped
      if (!usable() || !KEY.test(idempotencyKey) || !UUID.test(intentId) || !/^[0-9a-f]{64}$/.test(targetDigest)) return refusal('target-digest-mismatch')
      if (!(await csrf(sessionId, csrfToken, 'confirm'))) return refusal('csrf-invalid')
      const instant = now(); if (!instant) return refusal('clock-untrusted')
      return intentRepository.confirm({ actorId, idempotencyKey, intentId, targetDigest, now: instant })
    },
    async deliver({ deviceId, now: at } = {}) {
      const stopped = gate(); if (stopped) return stopped
      const instant = at === undefined ? now() : new Date(at); if (!validDate(instant) || !UUID.test(deviceId)) return refusal('clock-untrusted')
      const envelope = await intentRepository.claim({ deviceId, now: instant }); if (envelope?.error) return envelope
      const transport = await agentTransport.deliverReboot(Object.freeze({ operationId: envelope.operationId, intentId: envelope.intentId, deviceId: envelope.deviceId, executionNonce: envelope.executionNonce, expiresAt: envelope.expiresAt, targetDigest: envelope.targetDigest }))
      if (transport?.kind !== 'claimed' || transport.operationId !== envelope.operationId) return intentRepository.markFailedBeforeDispatch({ intentId: envelope.intentId, operationId: envelope.operationId, code: transport?.code ?? 'transport-disabled' })
      const privileged = await privilegedRebootPort.requestReboot(envelope)
      if (privileged?.kind !== 'accepted') return intentRepository.markFailedBeforeDispatch({ intentId: envelope.intentId, operationId: envelope.operationId, code: privileged?.code ?? 'privileged-action-disabled' })
      return intentRepository.markDispatched(envelope)
    },
    async acceptPostBootReport(report) { const stopped = gate(); if (stopped) return stopped; return evidenceSink.acceptPostBootReport(report) },
    async getStatus({ actorId, intentId } = {}) { const stopped = gate(); if (stopped) return stopped; return intentRepository.getStatus({ actorId, intentId }) },
  })
}
