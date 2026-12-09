import { createHash, randomUUID } from 'node:crypto'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const IDEMPOTENCY = /^[A-Za-z0-9._-]{1,160}$/

function unavailable(code, message) { const error = new Error(message); error.code = code; return error }
function canonicalDigest(intentId, targets) { return createHash('sha256').update(JSON.stringify({ intentId, targets: targets.map(({ deviceId }) => deviceId).sort() })).digest('hex') }
function validBody(body) { return body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 && Array.isArray(body.deviceIds) && body.deviceIds.length > 0 && body.deviceIds.length <= 100 && body.deviceIds.every((id) => typeof id === 'string' && UUID.test(id)) && new Set(body.deviceIds).size === body.deviceIds.length }
function required(value, name) { if (typeof value !== 'string' || value.length === 0 || value.length > 160) throw unavailable('MLC_REBOOT_REQUEST_INVALID', `${name} invalide`) }

export function createRebootIntentService({ enabled = false, repository = null, createId = randomUUID, now = () => new Date() } = {}) {
  if (typeof enabled !== 'boolean' || typeof createId !== 'function' || typeof now !== 'function') throw unavailable('MLC_REBOOT_UNAVAILABLE', 'Service reboot indisponible')
  const requireEnabled = () => { if (!enabled || !repository) throw unavailable('MLC_REBOOT_DISABLED', 'Reboot désactivé tant que les conditions runtime ne sont pas établies') }
  return Object.freeze({
    async createDraft({ actor, idempotencyKey, body } = {}) {
      requireEnabled(); required(actor, 'actor'); if (!IDEMPOTENCY.test(idempotencyKey) || !validBody(body)) throw unavailable('MLC_REBOOT_REQUEST_INVALID', 'Requête reboot invalide')
      const intentId = createId(); if (!UUID.test(intentId)) throw unavailable('MLC_REBOOT_UNAVAILABLE', 'Identifiant intention indisponible')
      const evaluated = await repository.resolveTargets(body.deviceIds)
      if (!Array.isArray(evaluated) || evaluated.length !== body.deviceIds.length) throw unavailable('MLC_REBOOT_UNAVAILABLE', 'Évaluation cible indisponible')
      const targets = evaluated.filter((target) => target?.status === 'ready').map(({ deviceId, devicePublicId, displayName, bootId = null }) => ({ deviceId, devicePublicId, displayName, bootId }))
      const rejectedTargets = evaluated.filter((target) => target?.status !== 'ready').map(({ deviceId, code = 'target-refused' }) => ({ deviceId, code }))
      if (targets.length === 0) throw unavailable('MLC_REBOOT_CONFIRMATION_REFUSED', 'Aucune cible reboot admissible')
      const draft = { intentId, state: 'draft', requestedBy: actor, targets, rejectedTargets, targetDigest: canonicalDigest(intentId, targets) }
      await repository.saveDraft(draft, { actor, idempotencyKey })
      return { intentId, state: 'draft', targets: targets.map(({ deviceId, devicePublicId, displayName }) => ({ deviceId, devicePublicId, displayName, status: 'ready' })), rejectedTargets, targetDigest: draft.targetDigest }
    },
    async confirm({ actor, idempotencyKey, intentId, body } = {}) {
      requireEnabled(); required(actor, 'actor'); if (!IDEMPOTENCY.test(idempotencyKey) || !UUID.test(intentId) || !body || Object.keys(body).join(',') !== 'targetDigest' || typeof body.targetDigest !== 'string' || !/^[0-9a-f]{64}$/.test(body.targetDigest)) throw unavailable('MLC_REBOOT_REQUEST_INVALID', 'Confirmation reboot invalide')
      const draft = await repository.loadDraft(intentId); if (!draft || draft.requestedBy !== actor || draft.state !== 'draft' || draft.targetDigest !== body.targetDigest) throw unavailable('MLC_REBOOT_CONFIRMATION_REFUSED', 'Confirmation reboot refusée')
      const confirmedAt = now(); if (!(confirmedAt instanceof Date) || Number.isNaN(confirmedAt.getTime())) throw unavailable('MLC_REBOOT_UNAVAILABLE', 'Horloge Centrale indisponible')
      const expiresAt = new Date(confirmedAt.getTime() + 5 * 60_000).toISOString()
      const targets = draft.targets.map((target) => ({ ...target, operationId: createId(), executionNonce: createId() }))
      if (targets.some((target) => !UUID.test(target.operationId) || !UUID.test(target.executionNonce))) throw unavailable('MLC_REBOOT_UNAVAILABLE', 'Identifiants d’exécution indisponibles')
      const stored = await repository.confirm({ intentId, actor, idempotencyKey, confirmedAt: confirmedAt.toISOString(), expiresAt, targetDigest: draft.targetDigest, targets })
      if (!stored || stored.state !== 'accepted') throw unavailable('MLC_REBOOT_CONFIRMATION_REFUSED', 'Confirmation reboot refusée')
      return { intentId, state: 'accepted', confirmedAt: confirmedAt.toISOString(), expiresAt, targetDigest: draft.targetDigest, results: targets.map(({ deviceId, operationId }) => ({ deviceId, operationId, state: 'queued' })) }
    },
    async getStatus({ actor, intentId } = {}) {
      requireEnabled(); required(actor, 'actor'); if (!UUID.test(intentId) || typeof repository.loadIntent !== 'function') throw unavailable('MLC_REBOOT_REQUEST_INVALID', 'Lecture reboot invalide')
      const intent = await repository.loadIntent(intentId)
      if (!intent || intent.requestedBy !== actor || typeof intent.state !== 'string' || !Array.isArray(intent.results)) throw unavailable('MLC_REBOOT_CONFIRMATION_REFUSED', 'Intention reboot indisponible')
      const results = intent.results.map(({ deviceId, operationId, state, failureCode = undefined }) => ({ deviceId, operationId, state, ...(failureCode === undefined ? {} : { failureCode }) }))
      const counts = { confirmedCount: 0, pendingCount: 0, expiredCount: 0, unconfirmedCount: 0, unknownCount: 0, failedCount: 0 }
      for (const result of results) {
        if (result.state === 'confirmed') counts.confirmedCount += 1
        else if (result.state === 'expired') counts.expiredCount += 1
        else if (result.state === 'unconfirmed') counts.unconfirmedCount += 1
        else if (result.state === 'execution-unknown') counts.unknownCount += 1
        else if (result.state === 'failed-before-dispatch') counts.failedCount += 1
        else counts.pendingCount += 1
      }
      return { intentId, state: intent.state, results, ...counts }
    },
  })
}
