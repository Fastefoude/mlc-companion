import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE = Object.freeze({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-mtls-001' })
const EVENT = Object.freeze({ eventId: '22222222-2222-4222-8222-222222222222', type: 'reboot_executed', occurredAt: '2030-01-15T12:00:00.000Z', payload: Object.freeze({ bootId: '33333333-3333-4333-8333-333333333333' }) })

async function invoke(server, { headers = {}, body = '', url = '/api/agent/v1/mtls/events' } = {}) {
  const request = Readable.from([Buffer.from(body)])
  request.method = 'POST'
  request.url = url
  request.headers = headers
  const result = { statusCode: null, body: '' }
  let finish
  const completed = new Promise((resolve) => { finish = resolve })
  const response = { writeHead(statusCode) { result.statusCode = statusCode }, end(chunk = '') { result.body += chunk; finish() } }
  server.emit('request', request, response)
  await completed
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}

function serverFor({ authenticate = async () => ({ configured: true, device: DEVICE }), recordBatch = async ({ events }) => ({ inserted: events.length }), influxEventsRelay = null } = {}) {
  const records = []
  const audits = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate },
    agentEventRepository: { recordBatch: async (input) => { records.push(input); return recordBatch(input) } },
    auditLog: { append: async (entry) => audits.push(entry) },
    createId: () => '44444444-4444-4444-8444-444444444444', influxEventsRelay,
  })
  return { server, records, audits }
}

test('POST events mTLS persiste le lot, est idempotent et audite sans payload', async () => {
  const { server, records, audits } = serverFor({ recordBatch: async () => ({ inserted: 1 }) })
  const body = JSON.stringify({ events: [EVENT] })
  const first = await invoke(server, { headers: { 'content-type': 'application/json' }, body })
  const replay = await invoke(server, { headers: { 'content-type': 'application/json' }, body })

  assert.equal(first.statusCode, 202)
  assert.deepEqual(first.json, { accepted: 1 })
  assert.equal(replay.statusCode, 202)
  assert.equal(records.length, 2)
  assert.deepEqual(records[0], { deviceId: DEVICE.id, events: [EVENT] })
  assert.deepEqual(audits[0].metadataRedacted, { deviceId: DEVICE.id, type: 'reboot_executed', count: 1 })
  assert.doesNotMatch(JSON.stringify(audits), /bootId|33333333/)
})

test('POST events mTLS refuse sans client signé, type inconnu, plus de 50 et payload secret ou trop volumineux', async () => {
  const missing = serverFor({ authenticate: async () => ({ configured: true, device: null }) })
  const unsigned = await invoke(missing.server, { body: JSON.stringify({ events: [EVENT] }) })
  assert.equal(unsigned.statusCode, 401)

  const { server, records } = serverFor()
  for (const body of [
    { events: [{ ...EVENT, type: 'unknown' }] },
    { events: Array.from({ length: 51 }, () => EVENT) },
    { events: [{ ...EVENT, payload: { token: 'never-store' } }] },
    { events: [{ ...EVENT, payload: { auth: 'never-store' } }] },
    { events: [{ ...EVENT, payload: { authorization: 'never-store' } }] },
    { events: [{ ...EVENT, payload: { cookie: 'never-store' } }] },
    { events: [{ ...EVENT, payload: { certificate: 'never-store' } }] },
    { events: [{ ...EVENT, payload: { note: 'x'.repeat(2049) } }] },
  ]) {
    const response = await invoke(server, { body: JSON.stringify(body) })
    assert.equal(response.statusCode, 400)
    assert.deepEqual(response.json, { error: 'evenements_invalides' })
  }
  assert.equal(records.length, 0)
})

test('POST events mTLS persiste realtime_variables dans sa projection exacte', async () => {
  const { server, records, audits } = serverFor()
  const event = {
    ...EVENT,
    type: 'realtime_variables',
    payload: {
      formatVersion: 1,
      collectedAt: '2030-01-15T12:00:00.000Z',
      variables: { systemBootedAt: '2030-01-15T11:00:00.000Z', 'companion.version': '5.1.0' },
    },
  }

  const response = await invoke(server, { body: JSON.stringify({ events: [event] }) })

  assert.equal(response.statusCode, 202)
  assert.deepEqual(response.json, { accepted: 1 })
  assert.deepEqual(records, [{ deviceId: DEVICE.id, events: [event] }])
  assert.deepEqual(audits[0].metadataRedacted, { deviceId: DEVICE.id, type: 'realtime_variables', count: 1 })
})

test('POST events mTLS accepte Tool Variables v2 bornées et refuse une clé sensible avant persistance', async () => {
  const { server, records } = serverFor()
  const payload = {
    formatVersion: 2,
    collectedAt: '2030-01-15T12:00:00.000Z',
    variables: { systemBootedAt: '2030-01-15T11:00:00.000Z' },
    toolVariables: [
      { key: 'videoproj.on', type: 'boolean', state: 'available', readAt: '2030-01-15T12:00:00.000Z', value: true },
      { key: 'videoproj.hours', type: 'number', state: 'pending', readAt: '2030-01-15T12:00:00.000Z' },
      { key: 'companion.version', type: 'string', state: 'error', readAt: '2030-01-15T12:00:00.000Z', error: 'variable_introuvable' },
    ],
  }
  const accepted = await invoke(server, { body: JSON.stringify({ events: [{ ...EVENT, type: 'realtime_variables', payload }] }) })
  assert.equal(accepted.statusCode, 202)
  assert.equal(records.length, 1)
  const refused = await invoke(server, { body: JSON.stringify({ events: [{ ...EVENT, type: 'realtime_variables', payload: { ...payload, toolVariables: [{ ...payload.toolVariables[0], key: 'project.password' }] } }] }) })
  assert.equal(refused.statusCode, 400)
  assert.equal(records.length, 1)
})

test('POST events mTLS refuse realtime_variables hors projection avant persistance et audit', async () => {
  const { server, records, audits } = serverFor()
  const realtime = {
    ...EVENT,
    type: 'realtime_variables',
    payload: {
      formatVersion: 1,
      collectedAt: '2030-01-15T12:00:00.000Z',
      variables: { systemBootedAt: '2030-01-15T11:00:00.000Z' },
    },
  }

  for (const payload of [
    { ...realtime.payload, credential: 'never-store' },
    { ...realtime.payload, authorization: 'never-store' },
    { ...realtime.payload, cookie: 'never-store' },
    { ...realtime.payload, certificate: 'never-store' },
    { ...realtime.payload, variables: { ...realtime.payload.variables, hostname: 'never-store' } },
  ]) {
    const response = await invoke(server, { body: JSON.stringify({ events: [{ ...realtime, payload }] }) })
    assert.equal(response.statusCode, 400)
    assert.deepEqual(response.json, { error: 'evenements_invalides' })
  }
  assert.equal(records.length, 0)
  assert.equal(audits.length, 0)
})

test('POST events mTLS refuse explicitement un appareil FK inconnu', async () => {
  const { server, audits } = serverFor({ recordBatch: async () => { const error = new Error('unknown'); error.code = 'AGENT_EVENT_DEVICE_UNKNOWN'; throw error } })
  const response = await invoke(server, { body: JSON.stringify({ events: [EVENT] }) })
  assert.equal(response.statusCode, 404)
  assert.deepEqual(response.json, { error: 'appareil_introuvable' })
  assert.equal(audits.length, 0)
})

test('POST events mTLS relaie après persistance sans attendre InfluxDB et journalise son échec sans payload', async () => {
  let releaseRelay
  const relayStarted = new Promise((resolve) => { releaseRelay = resolve })
  const relay = {
    relay: async (event) => {
      assert.deepEqual(event, { ...EVENT, deviceId: DEVICE.id, receivedAt: '2030-01-15T12:05:00.000Z' })
      await relayStarted
      throw new Error('influx indisponible')
    },
  }
  const persisted = { inserted: 1, events: [{ ...EVENT, receivedAt: '2030-01-15T12:05:00.000Z' }] }
  const { server, records, audits } = serverFor({ recordBatch: async () => persisted, influxEventsRelay: relay })

  const response = await invoke(server, { body: JSON.stringify({ events: [EVENT] }) })

  assert.equal(response.statusCode, 202)
  assert.deepEqual(response.json, { accepted: 1 })
  assert.deepEqual(records, [{ deviceId: DEVICE.id, events: [EVENT] }])
  releaseRelay()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(audits.at(-1).metadataRedacted, { category: 'influx_events_write_failed' })
  assert.doesNotMatch(JSON.stringify(audits), /bootId|33333333|influx indisponible/)
})
