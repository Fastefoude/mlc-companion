import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'

async function invoke(server, { url = '/api/admin/agent-events', headers = {}, body = '{}' } = {}) {
  const request = Readable.from([Buffer.from(body)])
  request.method = 'POST'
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

function serverFor({ influxEventsReader = null, verifyCsrf = () => true } = {}) {
  return createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    verifyCsrf,
    influxEventsReader,
  })
}

test('la lecture UI des événements utilise seulement Influx, applique les filtres et ne rend jamais le payload', async () => {
  const received = []
  const server = serverFor({
    influxEventsReader: {
      enabled: true,
      async list(filters) {
        received.push(filters)
        return {
          items: [{
            deviceId: DEVICE_ID,
            type: 'realtime_variables',
            occurredAt: '2030-01-15T12:00:00.000Z',
            receivedAt: '2030-01-15T12:05:00.000Z',
            toolVariables: [{ key: 'videoproj.on', type: 'boolean', state: 'available', readAt: '2030-01-15T12:00:00.000Z', value: true }],
            payload: { forbidden: 'payload-sentinel' },
          }],
          hasMore: true,
        }
      },
    },
  })

  const response = await invoke(server, {
    headers: { cookie: 'mlc_operator_session=admin-token', 'x-mlc-csrf': 'csrf', 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: DEVICE_ID, type: 'loop_failed', from: '2030-01-01T00:00:00.000Z', to: '2030-02-01T00:00:00.000Z', limit: 20, offset: 0 }),
  })

  assert.equal(response.statusCode, 200)
  assert.deepEqual(received, [{ deviceId: DEVICE_ID, type: 'loop_failed', from: '2030-01-01T00:00:00.000Z', to: '2030-02-01T00:00:00.000Z', limit: 20, offset: 0 }])
  assert.deepEqual(response.json, {
    source: 'influx',
    items: [{ deviceId: DEVICE_ID, type: 'realtime_variables', occurredAt: '2030-01-15T12:00:00.000Z', receivedAt: '2030-01-15T12:05:00.000Z', toolVariables: [{ key: 'videoproj.on', type: 'boolean', state: 'available', readAt: '2030-01-15T12:00:00.000Z', value: true }] }],
    page: { limit: 20, offset: 0, hasMore: true },
  })
  assert.doesNotMatch(JSON.stringify(response.json), /payload-sentinel|forbidden/)
})

test('la lecture UI exige session et CSRF, borne la pagination et annonce Influx désactivé sans appel', async () => {
  let calls = 0
  const disabled = serverFor({ influxEventsReader: { async list() { calls += 1; return { items: [], hasMore: false } } } })
  const disabledResponse = await invoke(disabled, {
    headers: { cookie: 'mlc_operator_session=admin-token', 'x-mlc-csrf': 'csrf', 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: DEVICE_ID }),
  })
  assert.equal(disabledResponse.statusCode, 200)
  assert.deepEqual(disabledResponse.json, { source: 'disabled', items: [], page: { limit: 20, offset: 0, hasMore: false } })
  assert.equal(calls, 0)

  const protectedServer = serverFor({ influxEventsReader: { enabled: true, list: async () => ({ items: [], hasMore: false }) }, verifyCsrf: () => false })
  const noCsrf = await invoke(protectedServer, { headers: { cookie: 'mlc_operator_session=admin-token', 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: DEVICE_ID }) })
  assert.equal(noCsrf.statusCode, 403)
  assert.deepEqual(noCsrf.json, { error: 'csrf_invalide' })

  const invalidPage = await invoke(protectedServer, {
    headers: { cookie: 'mlc_operator_session=admin-token', 'x-mlc-csrf': 'csrf', 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: DEVICE_ID, limit: 101 }),
  })
  assert.equal(invalidPage.statusCode, 403)
})
