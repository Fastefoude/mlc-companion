import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceRepository } from '../src/device-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'

const archivedRow = {
  id: deviceId,
  device_public_id: 'mlc-test-device-001',
  display_name: 'Pi de test local',
  enrollment_state: 'revoked',
  group_id: null,
  reported_versions: {},
  archived_at: new Date('2026-11-30T18:00:00.000Z'),
}

/**
 * Client factice qui répond à une file de résultats, dans l'ordre des appels.
 * Permet de vérifier aussi les SQL réellement émis (et ceux qui ne le sont pas).
 */
function createSequencedClient(results) {
  const calls = []
  let index = 0
  return {
    calls,
    client: {
      async connect() {},
      async query(sql, parameters) {
        calls.push({ sql, parameters })
        const next = results[indexPreserve()]
        index += 1
        return typeof next === 'function' ? next(sql, parameters) : next
      },
      async end() {},
    },
  }

  function indexPreserve() {
    return index
  }
}

function repositoryWith(fake) {
  return createDeviceRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient() {
      return fake.client
    },
  })
}

test('archive pose archived_at et retourne le modèle applicatif', async () => {
  const fake = createSequencedClient([{ rows: [archivedRow] }])
  const repository = repositoryWith(fake)

  const device = await repository.archive(deviceId)

  assert.equal(fake.calls[0].sql.includes('SET archived_at = now()'), true)
  assert.equal(fake.calls[0].sql.includes('archived_at IS NULL'), true)
  assert.deepEqual(fake.calls[0].parameters, [deviceId])
  assert.equal(device.id, deviceId)
  assert.equal(device.archivedAt.toISOString(), '2026-11-30T18:00:00.000Z')
})

test('archive retourne null quand l’appareil est déjà archivé ou inconnu', async () => {
  const fake = createSequencedClient([{ rows: [] }])
  const repository = repositoryWith(fake)

  assert.equal(await repository.archive(deviceId), null)
})

test('restore efface archived_at et refuse un appareil non archivé', async () => {
  const fake = createSequencedClient([{ rows: [archivedRow] }, { rows: [] }])
  const repository = repositoryWith(fake)

  const restored = await repository.restore(deviceId)
  assert.equal(fake.calls[0].sql.includes('SET archived_at = NULL'), true)
  assert.equal(restored.id, deviceId)

  assert.equal(await repository.restore(deviceId), null)
})

test('list exclut les archivés par défaut et les inclut sur demande', async () => {
  const fake = createSequencedClient([
    { rows: [] },
    { rows: [] },
  ])
  const repository = repositoryWith(fake)

  await repository.list({ limit: 10, offset: 0 })
  assert.equal(fake.calls[0].sql.includes('WHERE $3::boolean OR archived_at IS NULL'), true)
  assert.deepEqual(fake.calls[0].parameters, [10, 0, false])

  await repository.list({ limit: 10, offset: 0, includeArchived: true })
  assert.deepEqual(fake.calls[1].parameters, [10, 0, true])
})

test('list refuse un includeArchived non booléen', async () => {
  const fake = createSequencedClient([])
  const repository = repositoryWith(fake)

  await assert.rejects(
    () => repository.list({ limit: 10, offset: 0, includeArchived: 'oui' }),
    /includeArchived doit être un booléen/,
  )
  assert.equal(fake.calls.length, 0)
})

test('remove refuse la suppression quand des opérations existent, sans émettre de DELETE', async () => {
  const fake = createSequencedClient([
    { rows: [] },                        // BEGIN
    { rowCount: 1, rows: [{ id: deviceId }] },
    { rows: [{ operations: '3', campaign_targets: '1' }] },
    { rows: [] },                        // ROLLBACK
  ])
  const repository = repositoryWith(fake)

  const result = await repository.remove(deviceId)

  assert.deepEqual(result, {
    removed: false,
    reason: 'history_present',
    blocking: { operations: 3, campaignTargets: 1 },
  })
  const deletes = fake.calls.filter((call) => call.sql.startsWith('DELETE FROM devices'))
  assert.equal(deletes.length, 0, 'aucune suppression ne doit être tentée')
  assert.equal(fake.calls.at(-1).sql, 'ROLLBACK')
})

test('remove supprime un appareil sans historique (cascade sur le reste)', async () => {
  const fake = createSequencedClient([
    { rows: [] },                        // BEGIN
    { rowCount: 1, rows: [{ id: deviceId }] },
    { rows: [{ operations: '0', campaign_targets: '0' }] },
    { rowCount: 1, rows: [] },           // DELETE
    { rows: [] },                        // COMMIT
  ])
  const repository = repositoryWith(fake)

  const result = await repository.remove(deviceId)

  assert.deepEqual(result, { removed: true, reason: null, blocking: { operations: 0, campaignTargets: 0 } })
  const deleteCall = fake.calls.find((call) => call.sql.startsWith('DELETE FROM devices'))
  assert.ok(deleteCall, 'le DELETE doit être émis')
  assert.deepEqual(deleteCall.parameters, [deviceId])
  assert.equal(fake.calls.at(-1).sql, 'COMMIT')
})

test('remove retourne not_found pour un identifiant inconnu', async () => {
  const fake = createSequencedClient([
    { rows: [] },                        // BEGIN
    { rowCount: 0, rows: [] },
    { rows: [] },                        // ROLLBACK
  ])
  const repository = repositoryWith(fake)

  const result = await repository.remove(deviceId)

  assert.equal(result.removed, false)
  assert.equal(result.reason, 'not_found')
  assert.equal(fake.calls.some((call) => call.sql.startsWith('DELETE FROM devices')), false)
})

test('remove annule la transaction si la base échoue en cours de route', async () => {
  const fake = createSequencedClient([
    { rows: [] },
    { rowCount: 1, rows: [{ id: deviceId }] },
    () => {
      throw new Error('panne')
    },
    { rows: [] },                        // ROLLBACK
  ])
  const repository = repositoryWith(fake)

  await assert.rejects(() => repository.remove(deviceId), /panne/)
  assert.equal(fake.calls.at(-1).sql, 'ROLLBACK')
})
