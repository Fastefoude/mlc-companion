import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootIntentRepository } from '../src/reboot-intent-repository.mjs'
import { createRebootDedicatedFlow } from '../src/reboot-dedicated-flow.mjs'

const IDS = Object.freeze({
  device: '22222222-2222-4222-8222-222222222222',
  intent: '33333333-3333-4333-8333-333333333333',
  operation: '44444444-4444-4444-8444-444444444444',
})

function fakeClient(results) {
  const calls = []
  let index = 0
  return { calls, client: {
    async connect() { calls.push('connect') },
    async query(sql, parameters = []) { calls.push({ sql, parameters }); return results[index++] ?? { rows: [] } },
    async end() { calls.push('end') },
  } }
}

test('le repository refuse une cible sans baseline bootId durable et fige celle présente', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [
    { id: IDS.device, device_public_id: 'pi-a', display_name: 'Pi A', enrollment_state: 'enrolled', archived_at: null, pre_boot_id: 'boot-before' },
    { id: '55555555-5555-4555-8555-555555555555', device_public_id: 'pi-b', display_name: 'Pi B', enrollment_state: 'enrolled', archived_at: null, pre_boot_id: null },
  ] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  const results = await repository.resolveTargets([IDS.device, '55555555-5555-4555-8555-555555555555'])
  assert.deepEqual(results, [
    { deviceId: IDS.device, devicePublicId: 'pi-a', displayName: 'Pi A', status: 'ready', bootId: 'boot-before' },
    { deviceId: '55555555-5555-4555-8555-555555555555', status: 'rejected', code: 'boot-baseline-unavailable' },
  ])
  assert.match(fake.calls[2].sql, /device_reports/i)
  assert.match(fake.calls[2].sql, /\{variables,bootId\}/i)
  assert.doesNotMatch(fake.calls[2].sql, /systemBootedAt/i)
})

test('le flux aplatit rebootEvidence.operationId avant le repository', async () => {
  const received = []
  const flow = createRebootDedicatedFlow({
    enabled: true,
    runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true },
    clock: { now: () => new Date('2030-01-01T00:00:00.000Z') },
    intentRepository: { async recordBootEvidence(input) { received.push(input); return { state: 'confirmed' } } },
    authorization: { async verifyDevice() { return true } },
    csrfVerifier: { async verify() { return { ok: true } } },
    agentTransport: { async deliverReboot() { return null } },
    privilegedRebootPort: { async requestReboot() { return null } },
  })
  assert.deepEqual(await flow.acceptPostBootReport({
    deviceId: IDS.device, bootId: 'boot-after', bootedAt: '2030-01-01T00:01:00.000Z', rebootEvidence: { operationId: IDS.operation },
  }), { state: 'confirmed' })
  assert.deepEqual(received, [{ deviceId: IDS.device, operationId: IDS.operation, bootId: 'boot-after', bootedAt: '2030-01-01T00:01:00.000Z' }])
})
