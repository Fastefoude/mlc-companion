import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceRepository } from '../src/device-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'

function clientFrom(results) {
  const calls = []
  let index = 0
  return {
    calls,
    client: {
      async connect() {},
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })
        return results[index++] ?? { rows: [] }
      },
      async end() {},
    },
  }
}

function repository(fake) {
  return createDeviceRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
  })
}

test('countReferences renvoie found=false pour un appareil inconnu sans compter les références', async () => {
  const fake = clientFrom([{ rowCount: 0, rows: [] }])
  const result = await repository(fake).countReferences(deviceId)

  assert.deepEqual(result, { found: false, operations: 0, campaignTargets: 0 })
  assert.equal(fake.calls.length, 1)
})

test('countReferences compte les opérations et les cibles de campagne (chaînes PostgreSQL converties)', async () => {
  const fake = clientFrom([
    { rowCount: 1, rows: [{ id: deviceId }] },
    { rows: [{ operations: '4', campaign_targets: '2' }] },
  ])
  const result = await repository(fake).countReferences(deviceId)

  assert.deepEqual(result, { found: true, operations: 4, campaignTargets: 2 })
  assert.deepEqual(fake.calls[1].parameters, [deviceId])
})
