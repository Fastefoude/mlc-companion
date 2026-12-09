import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'
import { createDeviceReportRepository } from '../src/device-report-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'

async function invoke(server, { method = 'GET', url, headers = {} }) {
  const request = Readable.from([])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, body: '' }
  let finish
  const completed = new Promise((resolve) => { finish = resolve })
  const response = {
    writeHead(statusCode) { result.statusCode = statusCode },
    end(chunk = '') { result.body += chunk; finish() },
  }
  server.emit('request', request, response)
  await completed
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}

test('le repository lit seulement le dernier rapport projeté pour un appareil', async () => {
  const calls = []
  const client = {
    async connect() { calls.push('connect') },
    async query(sql, parameters) {
      calls.push({ sql, parameters })
      return { rows: [{
        collected_at: '2030-01-15T12:00:00.000Z',
        received_at: '2030-01-15T12:00:01.000Z',
        host: 'servercom-a',
        services: { companion: { state: 'active' } },
        system_booted_at: '2030-01-01T00:00:00.000Z',
        health: { cpuPercent: 0, memoryPercent: 42.5, temperatureC: null, diskPercent: 0, overallState: 'ok' },
      }] }
    },
    async end() { calls.push('end') },
  }
  const repository = createDeviceReportRepository({ databaseUrl: 'postgresql://example', createClient: () => client })

  assert.deepEqual(await repository.findLatestByDeviceId(deviceId), {
    collectedAt: '2030-01-15T12:00:00.000Z', receivedAt: '2030-01-15T12:00:01.000Z', host: 'servercom-a',
    services: { companion: { state: 'active' } },
    variables: { systemBootedAt: '2030-01-01T00:00:00.000Z' },
    health: { cpuPercent: 0, memoryPercent: 42.5, temperatureC: null, diskPercent: 0, overallState: 'ok' },
  })
  assert.match(calls[1].sql, /FROM device_reports/i)
  assert.match(calls[1].sql, /WHERE device_id = \$1/i)
  assert.match(calls[1].sql, /ORDER BY collected_at DESC/i)
  assert.match(calls[1].sql, /LIMIT 1/i)
  assert.match(calls[1].sql, /systemBootedAt/i)
  assert.doesNotMatch(calls[1].sql, /errors/i)
  assert.deepEqual(calls[1].parameters, [deviceId])
  assert.deepEqual(calls, [calls[0], calls[1], 'end'])
})

test('GET dernier rapport exige un administrateur, isole l appareil et ne retourne que la date de démarrage approuvée', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: (token) => token === 'admin-token' ? { valid: true, login: 'operator', role: 'administrator' } : { valid: false } },
    deviceRepository: { findById: async (id) => { calls.push(['device', id]); return id === deviceId ? { id, displayName: 'Salle A' } : null } },
    deviceReportRepository: {
      findLatestByDeviceId: async (id) => {
        calls.push(['report', id])
        return {
          collectedAt: '2030-01-15T12:00:00.000Z', receivedAt: '2030-01-15T12:00:01.000Z', host: 'servercom-a',
          services: { companion: { state: 'active' }, servercom: { state: 'inactive' }, injected: { state: '<script>' } },
          health: { cpuPercent: 0, memoryPercent: 0, temperatureC: null, diskPercent: 0, overallState: 'ok', secret: 'non' },
          variables: { 'companion.version': '4.0.0', systemBootedAt: '2030-01-01T00:00:00.000Z' }, errors: ['secret'],
        }
      },
    },
  })

  const absent = await invoke(server, { url: `/api/devices/${deviceId}/report` })
  assert.equal(absent.statusCode, 401)
  assert.deepEqual(calls, [])

  const missing = await invoke(server, { url: '/api/devices/22222222-2222-4222-8222-222222222222/report', headers: { cookie: 'mlc_operator_session=admin-token' } })
  assert.equal(missing.statusCode, 404)
  assert.deepEqual(calls, [['device', '22222222-2222-4222-8222-222222222222']])

  const response = await invoke(server, { url: `/api/devices/${deviceId}/report`, headers: { cookie: 'mlc_operator_session=admin-token' } })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json, {
    report: {
      collectedAt: '2030-01-15T12:00:00.000Z', receivedAt: '2030-01-15T12:00:01.000Z', host: 'servercom-a',
      services: { companion: 'active', servercom: 'inactive' },
      variables: { systemBootedAt: '2030-01-01T00:00:00.000Z' },
      health: { cpuPercent: 0, memoryPercent: 0, temperatureC: null, diskPercent: 0, temperatureState: null, overallState: 'ok' },
    },
  })
  assert.deepEqual(calls.at(-2), ['device', deviceId])
  assert.deepEqual(calls.at(-1), ['report', deviceId])
  assert.doesNotMatch(JSON.stringify(response.json), /errors|companion\.version|secret/i)
})

test('GET dernier rapport sérialise les dates PostgreSQL Date en ISO', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    deviceRepository: { findById: async () => ({ id: deviceId }) },
    deviceReportRepository: {
      findLatestByDeviceId: async () => ({
        collectedAt: new Date('2030-01-15T12:00:00.000Z'),
        receivedAt: new Date('2030-01-15T12:00:01.000Z'),
        host: 'servercom-a', services: {}, health: {},
      }),
    },
  })

  const response = await invoke(server, { url: `/api/devices/${deviceId}/report`, headers: { cookie: 'mlc_operator_session=admin-token' } })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json.report.collectedAt, '2030-01-15T12:00:00.000Z')
  assert.equal(response.json.report.receivedAt, '2030-01-15T12:00:01.000Z')
})

test('GET dernier rapport retourne une absence de rapport distincte d une erreur', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    deviceRepository: { findById: async () => ({ id: deviceId }) },
    deviceReportRepository: { findLatestByDeviceId: async () => null },
  })
  const response = await invoke(server, { url: `/api/devices/${deviceId}/report`, headers: { cookie: 'mlc_operator_session=admin-token' } })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json, { report: null })
})
