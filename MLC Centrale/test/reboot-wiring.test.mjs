import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const INTENT_ID = '22222222-2222-4222-8222-222222222222'
const OPERATION_ID = '33333333-3333-4333-8333-333333333333'

async function invoke(server, { method = 'POST', url, headers = {}, body = '' }) {
  const request = Readable.from([Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, body: '' }
  await new Promise((resolve) => {
    const response = {
      writeHead(statusCode) { result.statusCode = statusCode },
      end(chunk = '') { result.body += chunk; resolve() },
      once() {},
      off() {},
    }
    server.emit('request', request, response)
  })
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}

function administratorSession() {
  return { validate: () => ({ valid: true, login: 'administrator', role: 'administrator' }) }
}

test('les routes admin dédiées appellent la sélection puis la confirmation du flux injecté, jamais la voie générique', async () => {
  const calls = []
  const flow = {
    async select(input) { calls.push(['select', input]); return { intentId: INTENT_ID, targetDigest: 'a'.repeat(64), targets: [] } },
    async confirm(input) { calls.push(['confirm', input]); return { intentId: INTENT_ID, results: [{ deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'queued' }] } },
    async status() { return { intentId: INTENT_ID, results: [] } },
  }
  const server = createHealthServer({
    database: { ping: async () => true }, sessionStore: administratorSession(), rebootDedicatedFlow: flow,
    verifyCsrf: () => true,
  })
  const headers = { cookie: 'mlc_operator_session=test', 'x-mlc-csrf': 'csrf', 'idempotency-key': 'draft-1' }
  const selected = await invoke(server, { url: '/api/admin/reboot-intents', headers, body: JSON.stringify({ deviceIds: [DEVICE_ID] }) })
  assert.equal(selected.statusCode, 201)
  const confirmed = await invoke(server, { url: `/api/admin/reboot-intents/${INTENT_ID}/confirm`, headers: { ...headers, 'idempotency-key': 'confirm-1' }, body: JSON.stringify({ targetDigest: 'a'.repeat(64) }) })
  assert.equal(confirmed.statusCode, 200)
  assert.deepEqual(calls, [
    ['select', { actorId: 'administrator', sessionId: 'test', csrfToken: 'csrf', idempotencyKey: 'draft-1', deviceIds: [DEVICE_ID] }],
    ['confirm', { actorId: 'administrator', sessionId: 'test', csrfToken: 'csrf', idempotencyKey: 'confirm-1', intentId: INTENT_ID, targetDigest: 'a'.repeat(64) }],
  ])
})

test('le poll mTLS retourne seulement une enveloppe reboot dédiée injectée', async () => {
  const envelope = { operationId: OPERATION_ID, lease: { expiresAt: '2030-01-01T00:05:00.000Z' }, adapter: 'companion-runtime', action: 'reboot', reboot: { intentId: INTENT_ID, deviceId: DEVICE_ID, executionNonce: 'opaque', expiresAt: '2030-01-01T00:05:00.000Z', targetDigest: 'a'.repeat(64) } }
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: { id: DEVICE_ID } }) },
    rebootDedicatedFlow: { async poll(input) { assert.deepEqual(input, { deviceId: DEVICE_ID }); return envelope }, async acceptPostBootReport() { throw new Error('not called') } },
    operationRepository: { async expireLeases() { throw new Error('generic repository must not be used') } },
  })
  const response = await invoke(server, { url: '/api/agent/v1/mtls/poll', body: '{}' })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json, envelope)
})

test('la preuve post-boot mTLS est validée par le flux dédié et ne révèle pas bootId', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: { id: DEVICE_ID } }) },
    rebootDedicatedFlow: { async acceptPostBootReport(input) { calls.push(input); return { deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'confirmed' } } },
  })
  const response = await invoke(server, {
    url: '/api/agent/v1/mtls/reboot-evidence',
    body: JSON.stringify({ bootId: 'boot-after', bootedAt: '2030-01-01T00:01:00.000Z', rebootEvidence: { operationId: OPERATION_ID } }),
  })
  assert.equal(response.statusCode, 202)
  assert.deepEqual(response.json, { deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'confirmed' })
  assert.deepEqual(calls, [{ deviceId: DEVICE_ID, bootId: 'boot-after', bootedAt: '2030-01-01T00:01:00.000Z', rebootEvidence: { operationId: OPERATION_ID } }])
  assert.doesNotMatch(response.body, /boot-after/)
})

test('le rapport mTLS de dispatch appelle seulement la transition dédiée injectée', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: { id: DEVICE_ID } }) },
    rebootDedicatedFlow: { async acceptDispatchReport(input) { calls.push(input); return { deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'dispatched' } } },
  })
  const response = await invoke(server, { url: '/api/agent/v1/mtls/reboot-dispatch', body: JSON.stringify({ operationId: OPERATION_ID }) })
  assert.equal(response.statusCode, 202)
  assert.deepEqual(response.json, { deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'dispatched' })
  assert.deepEqual(calls, [{ deviceId: DEVICE_ID, operationId: OPERATION_ID }])
})

test('le rapport mTLS d exécution inconnue appelle la transition durable dédiée', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: { id: DEVICE_ID } }) },
    rebootDedicatedFlow: { async acceptExecutionUnknown(input) { calls.push(input); return { deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'execution-unknown' } } },
  })
  const response = await invoke(server, { url: '/api/agent/v1/mtls/reboot-unknown', body: JSON.stringify({ operationId: OPERATION_ID }) })
  assert.equal(response.statusCode, 202)
  assert.deepEqual(response.json, { deviceId: DEVICE_ID, operationId: OPERATION_ID, state: 'execution-unknown' })
  assert.deepEqual(calls, [{ deviceId: DEVICE_ID, operationId: OPERATION_ID }])
})
