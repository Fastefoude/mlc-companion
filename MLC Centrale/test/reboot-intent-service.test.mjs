import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootIntentService } from '../src/reboot-intent-service.mjs'

const ACTOR = 'administrator'
const DEVICE_A = '11111111-1111-4111-8111-111111111111'
const DEVICE_B = '22222222-2222-4222-8222-222222222222'
const IDS = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777']
const ids = () => { const values = [...IDS]; return () => values.shift() }

function repository() {
  const drafts = new Map()
  return {
    async resolveTargets(ids) {
      return ids.map((id) => id === DEVICE_A || id === DEVICE_B
        ? { deviceId: id, devicePublicId: `pi-${id.slice(0, 4)}`, displayName: `Pi ${id.slice(0, 4)}`, status: 'ready', bootId: `boot-${id}` }
        : { deviceId: id, status: 'rejected', code: 'unknown-device' })
    },
    async saveDraft(draft) { drafts.set(draft.intentId, draft); return draft },
    async loadDraft(intentId) { return drafts.get(intentId) ?? null },
    async confirm(input) {
      const record = { ...input, requestedBy: input.actor, state: 'accepted', results: input.targets.map(({ deviceId, operationId }) => ({ deviceId, operationId, state: 'queued' })) }
      drafts.set(input.intentId, record)
      return record
    },
    async loadIntent(intentId) { return drafts.get(intentId) ?? null },
  }
}

test('un brouillon reboot fige la sélection individuelle ou lot, refuse les champs inconnus et exige une confirmation exhaustive', async () => {
  const service = createRebootIntentService({ enabled: true, repository: repository(), createId: ids() })
  const draft = await service.createDraft({ actor: ACTOR, idempotencyKey: 'draft-1', body: { deviceIds: [DEVICE_A, DEVICE_B] } })
  assert.equal(draft.state, 'draft')
  assert.equal(draft.targets.length, 2)
  assert.match(draft.targetDigest, /^[0-9a-f]{64}$/)
  await assert.rejects(service.createDraft({ actor: ACTOR, idempotencyKey: 'draft-2', body: { deviceIds: [DEVICE_A], all: true } }), { code: 'MLC_REBOOT_REQUEST_INVALID' })
  await assert.rejects(service.confirm({ actor: ACTOR, idempotencyKey: 'confirm-1', intentId: draft.intentId, body: { targetDigest: '0'.repeat(64) } }), { code: 'MLC_REBOOT_CONFIRMATION_REFUSED' })
})

test('confirmation calcule un TTL fixe de cinq minutes, un résultat par cible et ne révèle jamais les nonces', async () => {
  const now = new Date('2030-01-01T00:00:00.000Z')
  const service = createRebootIntentService({ enabled: true, repository: repository(), createId: ids(), now: () => now })
  const draft = await service.createDraft({ actor: ACTOR, idempotencyKey: 'draft-3', body: { deviceIds: [DEVICE_A, DEVICE_B] } })
  const accepted = await service.confirm({ actor: ACTOR, idempotencyKey: 'confirm-3', intentId: draft.intentId, body: { targetDigest: draft.targetDigest } })
  assert.deepEqual(accepted.results.map((entry) => entry.state), ['queued', 'queued'])
  assert.equal(accepted.expiresAt, '2030-01-01T00:05:00.000Z')
  assert.doesNotMatch(JSON.stringify(accepted), /executionNonce/)
})

test('fonction désactivée refuse avant persistance et aucun accusé ne devient confirmé', async () => {
  let resolved = 0
  const service = createRebootIntentService({ enabled: false, repository: { async resolveTargets() { resolved += 1 } } })
  await assert.rejects(service.createDraft({ actor: ACTOR, idempotencyKey: 'draft-disabled', body: { deviceIds: [DEVICE_A] } }), { code: 'MLC_REBOOT_DISABLED' })
  assert.equal(resolved, 0)
})

test('vue de statut de lot garde les résultats par cible et ne transforme pas accepted en succès', async () => {
  const service = createRebootIntentService({ enabled: true, repository: repository(), createId: ids() })
  const draft = await service.createDraft({ actor: ACTOR, idempotencyKey: 'draft-status', body: { deviceIds: [DEVICE_A, DEVICE_B] } })
  const accepted = await service.confirm({ actor: ACTOR, idempotencyKey: 'confirm-status', intentId: draft.intentId, body: { targetDigest: draft.targetDigest } })
  const status = await service.getStatus({ actor: ACTOR, intentId: accepted.intentId })
  assert.equal(status.state, 'accepted')
  assert.deepEqual(status.results.map((entry) => entry.state), ['queued', 'queued'])
  assert.equal(status.confirmedCount, 0)
})
