import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootDedicatedFlow } from '../src/reboot-dedicated-flow.mjs'

const IDS = Object.freeze({
  device: '22222222-2222-4222-8222-222222222222',
  intent: '33333333-3333-4333-8333-333333333333',
  operation: '44444444-4444-4444-8444-444444444444',
})
const NOW = new Date('2030-01-01T00:00:00.000Z')

function harness({ enabled = true, prerequisites = { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true } } = {}) {
  const calls = []
  const repository = {
    async createDraft(input) { calls.push(['draft', input]); return { intentId: IDS.intent, state: 'draft', targets: [{ deviceId: IDS.device }], targetDigest: 'a'.repeat(64), rejectedTargets: [] } },
    async confirm(input) { calls.push(['confirm', input]); return { intentId: IDS.intent, state: 'accepted', results: [{ deviceId: IDS.device, operationId: IDS.operation, state: 'queued' }] } },
    async claim(input) { calls.push(['claim', input]); return { intentId: IDS.intent, operationId: IDS.operation, deviceId: IDS.device, executionNonce: 'A'.repeat(32), expiresAt: '2030-01-01T00:05:00.000Z', targetDigest: 'a'.repeat(64) } },
    async markDispatched(input) { calls.push(['dispatched', input]); return { deviceId: IDS.device, operationId: IDS.operation, state: 'dispatched' } },
    async markFailedBeforeDispatch(input) { calls.push(['failed', input]); return { state: 'failed-before-dispatch' } },
    async recordBootEvidence(input) { calls.push(['evidence', input]); return { deviceId: IDS.device, operationId: IDS.operation, state: 'confirmed' } },
    async getStatus(input) { calls.push(['status', input]); return { intentId: input.intentId, results: [] } },
  }
  const flow = createRebootDedicatedFlow({
    enabled, runtimePrerequisites: prerequisites, clock: { now: () => NOW }, intentRepository: repository,
    authorization: { async evaluateReboot({ deviceIds }) { return { allowed: deviceIds.map((deviceId) => ({ deviceId, devicePublicId: 'pi-1', displayName: 'Pi 1' })), rejected: [] } }, async verifyDevice({ deviceId }) { return deviceId === IDS.device } },
    csrfVerifier: { async verify() { return { ok: true } } },
    agentTransport: { async deliverReboot(envelope) { calls.push(['transport', envelope]); return { kind: 'claimed', operationId: envelope.operationId } } },
    privilegedRebootPort: { async requestReboot(envelope) { calls.push(['privileged', envelope]); return { kind: 'accepted' } } },
  })
  return { flow, calls }
}

test('le parcours dédié sélectionne, confirme, délivre et confirme uniquement par preuve bootId', async () => {
  const { flow, calls } = harness()
  const draft = await flow.select({ actorId: 'admin', sessionId: 'session', csrfToken: 'csrf', idempotencyKey: 'draft-1', deviceIds: [IDS.device] })
  assert.equal(draft.intentId, IDS.intent)
  const accepted = await flow.confirm({ actorId: 'admin', sessionId: 'session', csrfToken: 'csrf', idempotencyKey: 'confirm-1', intentId: IDS.intent, targetDigest: 'a'.repeat(64) })
  assert.equal(accepted.results[0].state, 'queued')
  const envelope = await flow.poll({ deviceId: IDS.device })
  assert.deepEqual(envelope, { operationId: IDS.operation, lease: { expiresAt: '2030-01-01T00:05:00.000Z' }, adapter: 'companion-runtime', action: 'reboot', reboot: { intentId: IDS.intent, deviceId: IDS.device, executionNonce: 'A'.repeat(32), expiresAt: '2030-01-01T00:05:00.000Z', targetDigest: 'a'.repeat(64) } })
  assert.equal((await flow.dispatch({ deviceId: IDS.device })).state, 'dispatched')
  assert.equal((await flow.acceptPostBootReport({ deviceId: IDS.device, bootId: 'boot-new', bootedAt: '2030-01-01T00:01:00.000Z', rebootEvidence: { operationId: IDS.operation } })).state, 'confirmed')
  assert.deepEqual(calls.map(([name]) => name), ['draft', 'confirm', 'claim', 'claim', 'transport', 'privileged', 'dispatched', 'evidence'])
})

test('le parcours ne livre rien si runtime est désactivé ou incomplet', async () => {
  const disabled = harness({ enabled: false })
  assert.deepEqual(await disabled.flow.select({}), { error: { code: 'feature-disabled', safe: true } })
  assert.deepEqual(disabled.calls, [])
  const incomplete = harness({ prerequisites: { clockAttested: true } })
  assert.deepEqual(await incomplete.flow.poll({ deviceId: IDS.device }), { error: { code: 'reboot-runtime-not-established', safe: true } })
  assert.deepEqual(incomplete.calls, [])
})

test('le flux délègue sélection et confirmation au service compatible avec le repository PostgreSQL', async () => {
  const calls = []
  const flow = createRebootDedicatedFlow({
    enabled: true,
    runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true },
    clock: { now: () => NOW },
    intentRepository: { async claim() { throw new Error('non appelé') }, async recordBootEvidence() { throw new Error('non appelé') } },
    intentService: {
      async createDraft(input) { calls.push(['draft', input]); return { intentId: IDS.intent, state: 'draft', targets: [], rejectedTargets: [], targetDigest: 'a'.repeat(64) } },
      async confirm(input) { calls.push(['confirm', input]); return { intentId: IDS.intent, state: 'accepted', results: [] } },
      async getStatus(input) { calls.push(['status', input]); return { intentId: input.intentId, results: [] } },
    },
    authorization: { async evaluateReboot({ deviceIds }) { return { allowed: deviceIds, rejected: [] } }, async verifyDevice() { return true } },
    csrfVerifier: { async verify() { return { ok: true } } },
    agentTransport: { async deliverReboot() { throw new Error('non appelé') } },
    privilegedRebootPort: { async requestReboot() { throw new Error('non appelé') } },
  })

  await flow.select({ actorId: 'admin', sessionId: 'session', csrfToken: 'csrf', idempotencyKey: 'draft-1', deviceIds: [IDS.device] })
  await flow.confirm({ actorId: 'admin', sessionId: 'session', csrfToken: 'csrf', idempotencyKey: 'confirm-1', intentId: IDS.intent, targetDigest: 'a'.repeat(64) })
  assert.deepEqual(calls, [
    ['draft', { actor: 'admin', idempotencyKey: 'draft-1', body: { deviceIds: [IDS.device] } }],
    ['confirm', { actor: 'admin', idempotencyKey: 'confirm-1', intentId: IDS.intent, body: { targetDigest: 'a'.repeat(64) } }],
  ])
})
