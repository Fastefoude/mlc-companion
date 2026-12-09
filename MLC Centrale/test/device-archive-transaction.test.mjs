import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperationRepository } from '../src/operation-repository.mjs'

const databaseUrl = 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central'
const deviceId = '44444444-4444-4444-8444-444444444444'

function createFakeClient(results) {
  const calls = []
  let index = 0
  let connections = 0
  return {
    calls,
    get connections() { return connections },
    client: {
      async connect() { connections += 1 },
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
    createId: () => '55555555-5555-4555-8555-555555555555',
  })
}

const deviceRow = {
  id: deviceId,
  device_public_id: 'dev-public',
  display_name: 'Poste atelier',
  enrollment_state: 'enrolled',
  group_id: null,
  reported_versions: {},
  archived_at: new Date('2026-12-09T00:00:00.000Z'),
}

test('archiveDeviceWithOperationCancellation verrouille l’appareil, annule, puis archive dans une seule transaction', async () => {
  const fake = createFakeClient([
    { rows: [] },                                              // BEGIN
    { rowCount: 1, rows: [{ id: deviceId }] },                 // SELECT device FOR UPDATE
    { rows: [{ id: 'op-queued', state: 'queued' }, { id: 'op-running', state: 'installing' }] },
    { rows: [] },                                              // UPDATE op-queued
    { rows: [{ sequence: 2 }] },
    { rows: [] },                                              // INSERT event op-queued
    { rows: [] },                                              // UPDATE op-running
    { rows: [{ sequence: 4 }] },
    { rows: [] },                                              // INSERT event op-running
    { rowCount: 1, rows: [deviceRow] },                        // UPDATE devices ... RETURNING
    { rows: [] },                                              // COMMIT
  ])

  const result = await repository(fake).archiveDeviceWithOperationCancellation({ deviceId, reason: 'device-archived' })

  assert.equal(fake.connections, 1, 'une seule connexion : une seule transaction')
  assert.equal(fake.calls[0].sql, 'BEGIN')
  assert.equal(fake.calls.at(-1).sql, 'COMMIT')
  assert.equal(fake.calls.filter((call) => call.sql === 'BEGIN').length, 1)
  assert.equal(fake.calls.filter((call) => call.sql === 'COMMIT').length, 1)

  // Verrou de la ligne appareil AVANT toute annulation : c'est lui qui
  // sérialise un archivage concurrent.
  const lockIndex = fake.calls.findIndex((call) => /SELECT id\s+FROM devices/i.test(call.sql))
  assert.ok(lockIndex !== -1)
  assert.match(fake.calls[lockIndex].sql, /FOR UPDATE/)
  assert.deepEqual(fake.calls[lockIndex].parameters, [deviceId])
  const operationsSelectIndex = fake.calls.findIndex((call) => /FROM operations/i.test(call.sql))
  assert.ok(lockIndex < operationsSelectIndex, 'appareil verrouillé avant lecture des opérations')

  const operationLock = fake.calls[operationsSelectIndex]
  assert.match(operationLock.sql, /FOR UPDATE/)
  assert.match(operationLock.sql, /state NOT IN \('done', 'failed', 'cancelled', 'expired'\)/)

  const updates = fake.calls.filter((call) => /UPDATE operations/i.test(call.sql))
  assert.equal(updates.length, 2)
  for (const update of updates) {
    assert.match(update.sql, /state = 'cancelled'/)
    assert.match(update.sql, /lease_owner = NULL/)
    assert.match(update.sql, /lease_expires_at = NULL/)
    assert.match(update.sql, /finished_at = now\(\)/)
    assert.match(update.sql, /failure_code = \$2/)
  }
  assert.deepEqual(updates[0].parameters, ['op-queued', 'device-archived'])

  const events = fake.calls.filter((call) => /INSERT INTO operation_events/i.test(call.sql))
  assert.equal(events.length, 2)
  assert.ok(events.every((event) => event.parameters[3] === 'operation.cancelled'))
  assert.ok(events.every((event) => event.parameters[6].reason === 'device-archived'))

  const archiveUpdate = fake.calls.find((call) => /UPDATE devices/i.test(call.sql))
  assert.match(archiveUpdate.sql, /SET archived_at = now\(\)/)
  assert.match(archiveUpdate.sql, /archived_at IS NULL/)
  assert.deepEqual(archiveUpdate.parameters, [deviceId])
  assert.ok(fake.calls.findIndex((call) => /UPDATE devices/i.test(call.sql)) > fake.calls.findIndex((call) => /UPDATE operations/i.test(call.sql)),
    'archivage après annulation, dans la même transaction')

  assert.deepEqual(result.cancelled, [
    { id: 'op-queued', previousState: 'queued' },
    { id: 'op-running', previousState: 'installing' },
  ])
  assert.equal(result.pendingCancelled, 1)
  assert.equal(result.inProgressAborted, 1)
  assert.equal(result.found, true)
  assert.equal(result.archivedDevice.id, deviceId)
  assert.equal(result.archivedDevice.devicePublicId, 'dev-public')
  assert.equal(result.archivedDevice.archivedAt.toISOString(), '2026-12-09T00:00:00.000Z')
})

test('archiveDeviceWithOperationCancellation n’annule ni n’archive un appareil absent', async () => {
  const fake = createFakeClient([
    { rows: [] },                          // BEGIN
    { rowCount: 0, rows: [] },             // SELECT device FOR UPDATE
    { rows: [] },                          // COMMIT
  ])
  const result = await repository(fake).archiveDeviceWithOperationCancellation({ deviceId, reason: 'device-archived' })

  assert.deepEqual(result, {
    found: false, archivedDevice: null, cancelled: [], pendingCancelled: 0, inProgressAborted: 0,
  })
  assert.equal(fake.calls.some((call) => /UPDATE operations/i.test(call.sql)), false)
  assert.equal(fake.calls.some((call) => /UPDATE devices/i.test(call.sql)), false)
  assert.equal(fake.calls.at(-1).sql, 'COMMIT')
})

test('archiveDeviceWithOperationCancellation sans opération active n’écrit aucune annulation', async () => {
  const fake = createFakeClient([
    { rows: [] },                          // BEGIN
    { rowCount: 1, rows: [{ id: deviceId }] },
    { rows: [] },                          // SELECT active (aucune)
    { rowCount: 1, rows: [deviceRow] },    // UPDATE devices
    { rows: [] },                          // COMMIT
  ])
  const result = await repository(fake).archiveDeviceWithOperationCancellation({ deviceId, reason: 'device-archived' })

  assert.deepEqual(result.cancelled, [])
  assert.equal(result.found, true)
  assert.equal(fake.calls.some((call) => /UPDATE operations/i.test(call.sql)), false)
  assert.equal(fake.calls.some((call) => /INSERT INTO operation_events/i.test(call.sql)), false)
  assert.ok(fake.calls.some((call) => /UPDATE devices/i.test(call.sql)))
})

test('archiveDeviceWithOperationCancellation reste idempotent quand l’appareil est déjà archivé', async () => {
  const fake = createFakeClient([
    { rows: [] },                          // BEGIN
    { rowCount: 1, rows: [{ id: deviceId, archived_at: new Date() }] },
    { rows: [{ id: 'op-late', state: 'queued' }] },
    { rows: [] },                          // UPDATE op-late
    { rows: [{ sequence: 1 }] },
    { rows: [] },                          // INSERT event
    { rowCount: 0, rows: [] },             // UPDATE devices : déjà archivé
    { rows: [] },                          // COMMIT
  ])
  const result = await repository(fake).archiveDeviceWithOperationCancellation({ deviceId, reason: 'device-archived' })

  assert.equal(result.found, true)
  assert.equal(result.archivedDevice, null, 'aucune seconde écriture d’archivage')
  assert.deepEqual(result.cancelled, [{ id: 'op-late', previousState: 'queued' }])
})

test('archiveDeviceWithOperationCancellation annule la transaction en cas d’erreur', async () => {
  const fake = createFakeClient([
    { rows: [] },                          // BEGIN
    { rowCount: 1, rows: [{ id: deviceId }] },
    { rows: [{ id: 'op-1', state: 'queued' }] },
    new Error('échec écriture'),
  ])
  await assert.rejects(
    () => repository(fake).archiveDeviceWithOperationCancellation({ deviceId, reason: 'device-archived' }),
    /échec écriture/,
  )
  assert.equal(fake.calls.at(-1).sql, 'ROLLBACK')
  assert.equal(fake.calls.some((call) => call.sql === 'COMMIT'), false)
})

test('archiveDeviceWithOperationCancellation refuse des entrées invalides avant toute connexion', async () => {
  const repo = createOperationRepository({
    databaseUrl,
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })
  await assert.rejects(() => repo.archiveDeviceWithOperationCancellation({ deviceId: '', reason: 'device-archived' }), /deviceId/)
  await assert.rejects(() => repo.archiveDeviceWithOperationCancellation({ deviceId, reason: '' }), /reason/)
})
