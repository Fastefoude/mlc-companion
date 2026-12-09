import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperationRepository } from '../src/operation-repository.mjs'

const databaseUrl = 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central'
const deviceId = '22222222-2222-4222-8222-222222222222'

function createFakeClient(results) {
  const calls = []
  let index = 0
  return {
    calls,
    client: {
      async connect() {},
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })
        const next = results[index++] ?? { rows: [] }
        if (next instanceof Error) throw next
        return next
      },
      async end() {},
    },
  }
}

function repository(fake) {
  return createOperationRepository({
    databaseUrl,
    createClient: () => fake.client,
    createId: () => '33333333-3333-4333-8333-333333333333',
  })
}

test('countActiveForDevice compte séparément pending et en-cours pour un appareil', async () => {
  const fake = createFakeClient([{ rows: [{ pending: '2', in_progress: '3' }] }])
  const result = await repository(fake).countActiveForDevice({ deviceId })

  assert.deepEqual(result, { pending: 2, inProgress: 3, total: 5 })
  const select = fake.calls.find((call) => /FROM operations/i.test(call.sql))
  assert.match(select.sql, /COUNT\(\*\) FILTER \(WHERE state = 'queued'\)/)
  assert.deepEqual(select.parameters, [deviceId])
})

test('countActiveForDevice renvoie zéro quand aucune ligne n’est renvoyée', async () => {
  const fake = createFakeClient([{ rows: [] }])
  assert.deepEqual(
    await repository(fake).countActiveForDevice({ deviceId }),
    { pending: 0, inProgress: 0, total: 0 },
  )
})

test('stopAllForDevice annule pending et en-cours, libère les leases et journalise chaque opération', async () => {
  const fake = createFakeClient([
    { rows: [] },                                           // BEGIN
    { rows: [{ id: 'op-queued', state: 'queued' }, { id: 'op-running', state: 'installing' }] },
    { rows: [] },                                           // UPDATE op-queued
    { rows: [{ sequence: 2 }] },                            // nextEventSequence op-queued
    { rows: [] },                                           // INSERT event op-queued
    { rows: [] },                                           // UPDATE op-running
    { rows: [{ sequence: 5 }] },                            // nextEventSequence op-running
    { rows: [] },                                           // INSERT event op-running
    { rows: [] },                                           // COMMIT
  ])
  const result = await repository(fake).stopAllForDevice({ deviceId, reason: 'device-deleted' })

  assert.equal(result.pendingCancelled, 1)
  assert.equal(result.inProgressAborted, 1)
  assert.equal(result.deleted, 0)
  assert.deepEqual(result.cancelled, [
    { id: 'op-queued', previousState: 'queued' },
    { id: 'op-running', previousState: 'installing' },
  ])

  const select = fake.calls.find((call) => /SELECT id, state/i.test(call.sql))
  assert.match(select.sql, /state NOT IN \('done', 'failed', 'cancelled', 'expired'\)/)
  assert.match(select.sql, /FOR UPDATE/)
  assert.deepEqual(select.parameters, [deviceId])

  const updates = fake.calls.filter((call) => /UPDATE operations/i.test(call.sql))
  assert.equal(updates.length, 2)
  for (const update of updates) {
    assert.match(update.sql, /state = 'cancelled'/)
    assert.match(update.sql, /lease_owner = NULL/)
    assert.match(update.sql, /lease_expires_at = NULL/)
    assert.match(update.sql, /finished_at = now\(\)/)
    assert.match(update.sql, /failure_code = \$2/)
  }
  assert.deepEqual(updates[0].parameters, ['op-queued', 'device-deleted'])

  const events = fake.calls.filter((call) => /INSERT INTO operation_events/i.test(call.sql))
  assert.equal(events.length, 2)
  assert.ok(events.every((event) => event.parameters[6].reason === 'device-deleted'))

  assert.equal(fake.calls.some((call) => /^DELETE FROM operations/i.test(call.sql)), false)
  assert.equal(fake.calls.at(-1).sql, 'COMMIT')
})

test('stopAllForDevice supprime l’historique quand deleteOperations est vrai', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [{ id: 'op-1', state: 'claimed' }] },
    { rows: [] },
    { rows: [{ sequence: 3 }] },
    { rows: [] },
    { rowCount: 4, rows: [] },                              // DELETE
    { rows: [] },
  ])
  const result = await repository(fake).stopAllForDevice({
    deviceId, reason: 'device-deleted', deleteOperations: true,
  })

  assert.equal(result.deleted, 4)
  const del = fake.calls.find((call) => /^DELETE FROM operations/i.test(call.sql))
  assert.ok(del)
  assert.deepEqual(del.parameters, [deviceId])
})

test('stopAllForDevice est idempotent : sans opération active il ne réécrit rien', async () => {
  const fake = createFakeClient([
    { rows: [] },                                           // BEGIN
    { rows: [] },                                           // SELECT (aucune active)
    { rows: [] },                                           // COMMIT
  ])
  const result = await repository(fake).stopAllForDevice({ deviceId, reason: 'device-archived' })

  assert.deepEqual(result.cancelled, [])
  assert.equal(result.pendingCancelled, 0)
  assert.equal(result.inProgressAborted, 0)
  assert.equal(fake.calls.some((call) => /UPDATE operations/i.test(call.sql)), false)
})

test('stopAllForDevice refuse un motif vide avant toute connexion', async () => {
  const repo = createOperationRepository({
    databaseUrl,
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })
  await assert.rejects(() => repo.stopAllForDevice({ deviceId, reason: '' }), /reason/)
})
