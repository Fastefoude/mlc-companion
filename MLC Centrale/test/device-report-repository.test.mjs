import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceReportRepository } from '../src/device-report-repository.mjs'

const report = {
  formatVersion: 1,
  collectedAt: '2030-01-15T12:00:00.000Z',
  host: { hostname: 'mlc-pi-01' },
  services: [{ name: 'companion', status: 'running' }],
  health: { status: 'ok' },
  variables: { 'companion.version': '4.0.0' },
  errors: [],
}

function createClientHarness() {
  const calls = []
  return {
    calls,
    createClient() {
      return {
        async connect() { calls.push(['connect']) },
        async query(sql, parameters) {
          calls.push(['query', sql, parameters])
          return { rows: [{
            id: parameters[0],
            device_id: parameters[1],
            collected_at: parameters[2],
            report: parameters[3],
            received_at: '2030-01-15T12:00:01.000Z',
          }] }
        },
        async end() { calls.push(['end']) },
      }
    },
  }
}

test('le repository persiste un rapport JSONB lié à l appareil et retourne son modèle', async () => {
  const harness = createClientHarness()
  const repository = createDeviceReportRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => harness.createClient(),
  })

  const entry = await repository.record({
    id: '22222222-2222-4222-8222-222222222222',
    deviceId: '11111111-1111-4111-8111-111111111111',
    report,
  })

  assert.deepEqual(entry, {
    id: '22222222-2222-4222-8222-222222222222',
    deviceId: '11111111-1111-4111-8111-111111111111',
    collectedAt: report.collectedAt,
    receivedAt: '2030-01-15T12:00:01.000Z',
    report,
  })
  assert.match(harness.calls[1][1], /INSERT INTO device_reports/i)
  assert.deepEqual(harness.calls[1][2], [entry.id, entry.deviceId, report.collectedAt, report])
  assert.deepEqual(harness.calls.at(-1), ['end'])
})

test('le repository refuse un rapport sans collectedAt avant toute connexion', async () => {
  const repository = createDeviceReportRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.record({ id: '22222222-2222-4222-8222-222222222222', deviceId: '11111111-1111-4111-8111-111111111111', report: {} }),
    /collectedAt/,
  )
})

test('le repository persiste le rapport et actualise atomiquement la dernière activité avec l heure serveur', async () => {
  const harness = createClientHarness()
  const repository = createDeviceReportRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => harness.createClient(),
  })

  const entry = await repository.record({
    id: '44444444-4444-4444-8444-444444444444',
    deviceId: '11111111-1111-4111-8111-111111111111',
    report,
  })

  assert.equal(entry.receivedAt, '2030-01-15T12:00:01.000Z')
  assert.match(harness.calls[1][1], /UPDATE devices/i)
  assert.match(harness.calls[1][1], /last_seen_at/i)
  assert.match(harness.calls[1][1], /received_at/i)
  assert.doesNotMatch(harness.calls[1][1], /\$3.*last_seen_at/i)
})
