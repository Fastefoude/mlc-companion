import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_DEVICE_ID = '22222222-2222-4222-8222-222222222222'
const REQUEST_ID = '33333333-3333-4333-8333-333333333333'

async function invoke(server, { method, url, headers = {}, body = '' }) {
  const request = Readable.from([Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, body: '' }
  await new Promise((resolve) => {
    const response = { writeHead(statusCode) { result.statusCode = statusCode }, end(chunk = '') { result.body += chunk; resolve() } }
    server.emit('request', request, response)
  })
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}

function authenticatedServer({ requestDailyRefresh = async () => ({ requestId: REQUEST_ID, deviceId: DEVICE_ID, state: 'requested', requestedAt: '2030-01-01T00:00:00.000Z', expiresAt: '2030-01-01T00:05:00.000Z' }), latestDailyRefresh = async () => null, latestRealtimeVariables = async () => ({ deviceId: DEVICE_ID, receivedAt: '2030-01-01T00:01:00.000Z', payload: { formatVersion: 2, collectedAt: '2030-01-01T00:01:00.000Z', variables: { systemBootedAt: '2030-01-01T00:00:00.000Z' }, toolVariables: [{ key: 'studio.program', type: 'number', state: 'available', value: 7, readAt: '2030-01-01T00:01:00.000Z' }] } }), recordBatch = async ({ events }) => ({ inserted: events.length }), acceptProof = async () => ({ state: 'succeeded', completedAt: '2030-01-01T00:01:00.000Z' }) } = {}) {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, role: 'administrator', login: 'admin' }) },
    verifyCsrf: () => true,
    dailyRefreshRepository: { request: async (input) => { calls.push(['request', input]); return requestDailyRefresh(input) }, latest: async (input) => { calls.push(['latest', input]); return latestDailyRefresh(input) }, expire: async () => { calls.push(['expire']); }, acceptProof: async (input) => { calls.push(['proof', input]); return acceptProof(input) } },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: { id: DEVICE_ID, devicePublicId: 'device-a' } }) },
    agentEventRepository: { recordBatch, latestRealtimeVariables },
    auditLog: { append: async () => {} },
    createId: () => REQUEST_ID,
  })
  return { server, calls }
}

test('admin requests only daily variables for the targeted device after CSRF', async () => {
  const { server, calls } = authenticatedServer()
  const response = await invoke(server, { method: 'POST', url: `/api/admin/devices/${DEVICE_ID}/daily-variables/refresh`, headers: { cookie: 'mlc_operator_session=test-session', 'x-mlc-csrf': 'csrf' } })
  assert.equal(response.statusCode, 202)
  assert.equal(response.json.state, 'requested')
  assert.deepEqual(calls[0], ['request', { requestId: REQUEST_ID, deviceId: DEVICE_ID, requestedBy: 'admin' }])
})

test('proof only succeeds after persisted realtime collection correlated to the authenticated device', async () => {
  const { server, calls } = authenticatedServer()
  const event = { eventId: '44444444-4444-4444-8444-444444444444', type: 'realtime_variables', occurredAt: '2030-01-01T00:01:00.000Z', payload: { formatVersion: 2, collectedAt: '2030-01-01T00:01:00.000Z', variables: { systemBootedAt: '2030-01-01T00:00:00.000Z' }, toolVariables: [], collection: { kind: 'daily-refresh', requestId: REQUEST_ID, deviceId: DEVICE_ID, completedAt: '2030-01-01T00:01:00.000Z' } } }
  const response = await invoke(server, { method: 'POST', url: '/api/agent/v1/mtls/events', body: JSON.stringify({ events: [event] }) })
  assert.equal(response.statusCode, 202)
  assert.deepEqual(calls.at(-1), ['proof', { requestId: REQUEST_ID, deviceId: DEVICE_ID, completedAt: '2030-01-01T00:01:00.000Z' }])

  const wrong = { ...event, eventId: '55555555-5555-4555-8555-555555555555', payload: { ...event.payload, collection: { ...event.payload.collection, deviceId: OTHER_DEVICE_ID } } }
  const refused = await invoke(server, { method: 'POST', url: '/api/agent/v1/mtls/events', body: JSON.stringify({ events: [wrong] }) })
  assert.equal(refused.statusCode, 400)
  assert.equal(calls.filter(([kind]) => kind === 'proof').length, 1)
})

test('admin reads the per-device daily refresh state after expiry processing', async () => {
  const refresh = { requestId: REQUEST_ID, deviceId: DEVICE_ID, state: 'failed', requestedAt: '2030-01-01T00:00:00.000Z', claimedAt: '2030-01-01T00:01:00.000Z', completedAt: null, expiresAt: '2030-01-01T00:05:00.000Z' }
  const { server, calls } = authenticatedServer({ latestDailyRefresh: async () => refresh })
  const sessionCookie = 'mlc_operator_' + 'session=valid'
  const response = await invoke(server, { method: 'GET', url: `/api/admin/devices/${DEVICE_ID}/daily-variables/refresh/status`, headers: { cookie: sessionCookie } })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json, refresh)
  assert.deepEqual(calls.slice(0, 2), [['expire'], ['latest', { deviceId: DEVICE_ID }]])
})

test('admin lit le dernier moniteur reçu depuis PostgreSQL sans dépendre d’Influx', async () => {
  const { server } = authenticatedServer()
  const sessionCookie = 'mlc_operator_' + 'session=valid'
  const response = await invoke(server, { method: 'GET', url: `/api/admin/devices/${DEVICE_ID}/realtime-variables`, headers: { cookie: sessionCookie } })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json, { deviceId: DEVICE_ID, receivedAt: '2030-01-01T00:01:00.000Z', toolVariables: [{ key: 'studio.program', type: 'number', state: 'available', value: 7, readAt: '2030-01-01T00:01:00.000Z' }] })
})
