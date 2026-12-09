import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootIntentRepository } from '../src/reboot-intent-repository.mjs'

const DEVICE_ID = '22222222-2222-4222-8222-222222222222'
const OPERATION_ID = '44444444-4444-4444-8444-444444444444'

function fakeClient(results) {
  const calls = []
  let index = 0
  return { calls, client: {
    async connect() { calls.push('connect') },
    async query(sql, parameters = []) { calls.push({ sql, parameters }); return results[index++] ?? { rows: [] } },
    async end() { calls.push('end') },
  } }
}

test('la baseline est un bootId explicite et jamais systemBootedAt', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [] }, { rows: [] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  await repository.resolveTargets([DEVICE_ID])
  assert.match(fake.calls[2].sql, /\{variables,bootId\}/)
  assert.doesNotMatch(fake.calls[2].sql, /systemBootedAt/)
})

test('une perte de rapport après frontière privilégiée devient durablement execution-unknown', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [{ intent_id: '33333333-3333-4333-8333-333333333333', device_id: DEVICE_ID, operation_id: OPERATION_ID, state: 'execution-unknown' }] }, { rows: [] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.deepEqual(await repository.markExecutionUnknown({ deviceId: DEVICE_ID, operationId: OPERATION_ID, reportedAt: '2030-01-01T00:01:00.000Z' }), {
    intentId: '33333333-3333-4333-8333-333333333333', deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'execution-unknown',
  })
  assert.match(fake.calls[2].sql, /execution-unknown/)
  assert.match(fake.calls[2].sql, /state IN \('claimed', 'dispatched', 'execution-unknown'\)/)
})

test('claim verrouille le garde global et refuse au plafond de concurrence', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [{ singleton: true }] }, { rows: [] }, { rows: [{ active_count: 4 }] }, { rows: [] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.equal(await repository.claim({ deviceId: DEVICE_ID, now: new Date('2030-01-01T00:00:00.000Z') }), null)
  assert.match(fake.calls[2].sql, /reboot_dispatch_gate/i)
  assert.match(fake.calls[3].sql, /SET state = 'expired'/i)
  assert.match(fake.calls[4].sql, /COUNT\(\*\)/i)
  assert.match(fake.calls[4].sql, /active_count/i)
})
