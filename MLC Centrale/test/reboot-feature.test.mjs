import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootFeature, createInMemoryRebootIntentRepository } from '../src/reboot-feature.mjs'

const ACTOR = 'administrator'
const DEVICE_A = '11111111-1111-4111-8111-111111111111'
const DEVICE_B = '22222222-2222-4222-8222-222222222222'
const ids = (() => { let value = 0; return () => `00000000-0000-4000-8000-${String(++value).padStart(12, '0')}` })()

function createFeature({ enabled = true, runtimePrerequisites = { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true }, now = new Date('2030-01-01T00:00:00.000Z') } = {}) {
  const repository = createInMemoryRebootIntentRepository({ createId: ids })
  const calls = { transport: [], privileged: [] }
  const feature = createRebootFeature({
    enabled,
    runtimePrerequisites,
    clock: { now: () => now },
    intentRepository: repository,
    authorization: { async evaluateReboot({ deviceIds }) { return { allowed: deviceIds.filter((id) => id === DEVICE_A || id === DEVICE_B).map((deviceId) => ({ deviceId, devicePublicId: `pi-${deviceId.slice(0, 4)}`, displayName: 'Pi test', bootId: 'boot-before' })), rejected: deviceIds.filter((id) => id !== DEVICE_A && id !== DEVICE_B).map((deviceId) => ({ deviceId, code: 'scope-denied' })) } } },
    csrfVerifier: { async verify() { return { ok: true } } },
    agentTransport: { async deliverReboot(envelope) { calls.transport.push(envelope); return { kind: 'claimed', operationId: envelope.operationId } } },
    privilegedRebootPort: { async requestReboot(command) { calls.privileged.push(command); return { kind: 'accepted' } } },
    evidenceSink: { async acceptPostBootReport(report) { return repository.recordBootEvidence(report) } },
  })
  return { feature, repository, calls }
}

async function draftAndConfirm(feature, deviceIds = [DEVICE_A]) {
  const draft = await feature.createDraft({ actorId: ACTOR, sessionId: 'session', csrfToken: 'csrf', idempotencyKey: 'draft-key', deviceIds })
  return feature.confirm({ actorId: ACTOR, sessionId: 'session', csrfToken: 'csrf', idempotencyKey: 'confirm-key', intentId: draft.intentId, targetDigest: draft.targetDigest })
}

test('réussite simulée : confirmation, dispatch et seule preuve bootId changée confirment une cible', async () => {
  const { feature, calls } = createFeature()
  const confirmed = await draftAndConfirm(feature)
  const delivered = await feature.deliver({ deviceId: DEVICE_A, now: '2030-01-01T00:01:00.000Z' })
  assert.equal(confirmed.results[0].state, 'queued')
  assert.equal(delivered.state, 'dispatched')
  assert.equal(calls.transport.length, 1)
  assert.equal(calls.privileged.length, 1)
  const evidence = await feature.acceptPostBootReport({ deviceId: DEVICE_A, bootId: 'boot-after', bootedAt: '2030-01-01T00:01:10.000Z', rebootEvidence: { operationId: delivered.operationId } })
  assert.equal(evidence.state, 'confirmed')
})

test('lot partiel garde un résultat distinct par cible et ne transforme pas accepted en succès', async () => {
  const { feature } = createFeature()
  const accepted = await draftAndConfirm(feature, [DEVICE_A, DEVICE_B])
  assert.equal(accepted.results.length, 2)
  assert.deepEqual(accepted.results.map(({ state }) => state), ['queued', 'queued'])
  const delivered = await feature.deliver({ deviceId: DEVICE_A, now: '2030-01-01T00:01:00.000Z' })
  await feature.acceptPostBootReport({ deviceId: DEVICE_A, bootId: 'boot-after-a', bootedAt: '2030-01-01T00:01:10.000Z', rebootEvidence: { operationId: delivered.operationId } })
  const status = await feature.getStatus({ actorId: ACTOR, intentId: accepted.intentId })
  assert.deepEqual(status.results.map(({ state }) => state), ['confirmed', 'queued'])
  assert.equal(status.confirmedCount, 1)
  assert.equal(status.pendingCount, 1)
})

test('refuse CSRF, autorisation, activation et runtime avant dépôt ou ports', async () => {
  const disabled = createFeature({ enabled: false })
  assert.deepEqual(await disabled.feature.createDraft({ actorId: ACTOR, sessionId: 's', csrfToken: 'csrf', idempotencyKey: 'key', deviceIds: [DEVICE_A] }), { error: { code: 'feature-disabled', safe: true } })
  assert.equal(disabled.calls.transport.length, 0)
  const runtime = createFeature({ runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: false, postBootEvidenceValidated: true } })
  assert.deepEqual(await runtime.feature.createDraft({ actorId: ACTOR, sessionId: 's', csrfToken: 'csrf', idempotencyKey: 'key', deviceIds: [DEVICE_A] }), { error: { code: 'reboot-runtime-not-established', safe: true } })
  const csrf = createFeature()
  csrf.feature = createRebootFeature({ enabled: true, runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true }, clock: { now: () => new Date('2030-01-01T00:00:00.000Z') }, intentRepository: csrf.repository, authorization: { async evaluateReboot() { throw new Error('must not authorize') } }, csrfVerifier: { async verify() { return { ok: false } } }, agentTransport: { async deliverReboot() { throw new Error('must not transport') } }, privilegedRebootPort: { async requestReboot() { throw new Error('must not call') } }, evidenceSink: { async acceptPostBootReport() { throw new Error('must not call') } } })
  assert.deepEqual(await csrf.feature.createDraft({ actorId: ACTOR, sessionId: 's', csrfToken: 'bad', idempotencyKey: 'key', deviceIds: [DEVICE_A] }), { error: { code: 'csrf-invalid', safe: true } })
})

test('expiration et rejeu refusent sans second appel privilégié', async () => {
  const { feature, calls } = createFeature()
  await draftAndConfirm(feature)
  const first = await feature.deliver({ deviceId: DEVICE_A, now: '2030-01-01T00:01:00.000Z' })
  assert.equal(first.state, 'dispatched')
  assert.deepEqual(await feature.deliver({ deviceId: DEVICE_A, now: '2030-01-01T00:01:01.000Z' }), { error: { code: 'nonce-already-consumed', safe: true } })
  assert.equal(calls.privileged.length, 1)
  const expiring = createFeature()
  await draftAndConfirm(expiring.feature)
  assert.deepEqual(await expiring.feature.deliver({ deviceId: DEVICE_A, now: '2030-01-01T00:05:00.000Z' }), { error: { code: 'intent-expired', safe: true } })
  assert.equal(expiring.calls.privileged.length, 0)
})

test('rollback atomique : échec de génération ne laisse ni opération ni nonce après confirmation refusée', async () => {
  const generated = [
    '00000000-0000-4000-8000-000000000101',
    '00000000-0000-4000-8000-000000000102',
    'not-a-uuid',
  ]
  const repository = createInMemoryRebootIntentRepository({ createId: () => generated.shift() })
  const draft = await repository.createDraft({ actorId: ACTOR, idempotencyKey: 'draft-rollback', targets: [{ deviceId: DEVICE_A }], rejectedTargets: [] })
  assert.deepEqual(await repository.confirm({ actorId: ACTOR, idempotencyKey: 'confirm-rollback', intentId: draft.intentId, targetDigest: draft.targetDigest, now: new Date('2030-01-01T00:00:00.000Z') }), { error: { code: 'clock-untrusted', safe: true } })
  const status = await repository.getStatus({ actorId: ACTOR, intentId: draft.intentId })
  assert.equal(status.state, 'draft')
  assert.deepEqual(status.results, [{ deviceId: DEVICE_A, operationId: null, state: 'draft', failure: null, evidence: null }])
})

test('preuve post-boot après expiration est refusée et ne confirme pas la cible', async () => {
  const { feature } = createFeature()
  const accepted = await draftAndConfirm(feature)
  const dispatched = await feature.deliver({ deviceId: DEVICE_A, now: '2030-01-01T00:01:00.000Z' })
  assert.deepEqual(await feature.acceptPostBootReport({ deviceId: DEVICE_A, bootId: 'boot-after', bootedAt: '2030-02-01T00:00:00.000Z', rebootEvidence: { operationId: dispatched.operationId } }), { error: { code: 'post-boot-evidence-invalid', safe: true } })
  const status = await feature.getStatus({ actorId: ACTOR, intentId: accepted.intentId })
  assert.equal(status.results[0].state, 'dispatched')
})
