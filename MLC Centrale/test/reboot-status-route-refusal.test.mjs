import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'
import { createOperatorSessionStore } from '../src/operator-session-store.mjs'

// Sonde comportementale sans socket : la requête est émise directement sur le
// serveur HTTP, les dépendances (session, flux reboot) sont des doubles.
const INTENT_ID = '22222222-2222-4222-8222-222222222222'
const STATUS_URL = `/api/admin/reboot-intents/${INTENT_ID}`

async function invoke(server, { method = 'GET', url, headers = {}, body = '' }) {
  const request = Readable.from([Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, headers: {}, body: '' }
  await new Promise((resolve) => {
    const response = {
      writeHead(statusCode, responseHeaders) {
        result.statusCode = statusCode
        result.headers = responseHeaders ?? {}
      },
      end(chunk = '') { result.body += chunk; resolve() },
      once() {},
      off() {},
    }
    server.emit('request', request, response)
  })
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}

function createHarness(options = {}) {
  const store = createOperatorSessionStore()
  const token = store.create({ login: 'admin', role: 'administrator' })
  const server = createHealthServer({
    database: { ping: async () => true },
    credentialStore: { authenticate: async () => true },
    sessionStore: store,
    ...options,
  })
  return {
    store,
    server,
    cookie: `mlc_operator_session=${token}`,
    get: (url = STATUS_URL) => invoke(server, { method: 'GET', url, headers: { cookie: `mlc_operator_session=${token}` } }),
  }
}

test('un refus reboot-runtime-not-established du flux est propagé en 503 sur la route de statut', async () => {
  const calls = []
  const harness = createHarness({
    rebootDedicatedFlow: {
      async status(input) {
        calls.push(input)
        return { error: { code: 'reboot-runtime-not-established', safe: true } }
      },
    },
  })

  const response = await harness.get()

  assert.equal(calls.length, 1, 'le flux doit être interrogé une seule fois')
  assert.deepEqual(calls[0], { actorId: 'admin', intentId: INTENT_ID })
  assert.equal(response.statusCode, 503)
  assert.deepEqual(response.json, { error: 'reboot_refuse', code: 'reboot-runtime-not-established' })
})

test('un refus feature-disabled renvoyé par le flux est propagé en 503', async () => {
  const harness = createHarness({
    rebootDedicatedFlow: {
      async status() { return { error: { code: 'feature-disabled', safe: true } } },
    },
  })

  const response = await harness.get()

  assert.equal(response.statusCode, 503)
  assert.deepEqual(response.json, { error: 'reboot_refuse', code: 'feature-disabled' })
})

test('feature-disabled reste fail-closed quand aucun flux ni service reboot n’est câblé', async () => {
  const harness = createHarness()

  const response = await harness.get()

  assert.equal(response.statusCode, 503)
  assert.deepEqual(response.json, { error: 'reboot_refuse', code: 'feature-disabled' })
})

test('un refus du service historique (getStatus) est propagé avec son code', async () => {
  const harness = createHarness({
    rebootIntentService: {
      async getStatus() { return { error: { code: 'reboot-conflict-active', safe: true } } },
    },
  })

  const response = await harness.get()

  assert.equal(response.statusCode, 409)
  assert.deepEqual(response.json, { error: 'reboot_refuse', code: 'reboot-conflict-active' })
})

test('une exception MLC_REBOOT_DISABLED du flux reste un 503 feature-disabled', async () => {
  const harness = createHarness({
    rebootDedicatedFlow: {
      async status() { throw Object.assign(new Error('désactivé'), { code: 'MLC_REBOOT_DISABLED' }) },
    },
  })

  const response = await harness.get()

  assert.equal(response.statusCode, 503)
  assert.deepEqual(response.json, { error: 'reboot_refuse', code: 'feature-disabled' })
})

test('un état de succès du flux reste un 200 avec le corps intact', async () => {
  const state = { intentId: INTENT_ID, results: [{ deviceId: 'device-1', state: 'dispatched' }] }
  const harness = createHarness({
    rebootDedicatedFlow: { async status() { return state } },
  })

  const response = await harness.get()

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json, state)
})

test('la route de statut exige toujours une session administrateur', async () => {
  const harness = createHarness({
    rebootDedicatedFlow: {
      async status() { return { error: { code: 'reboot-runtime-not-established', safe: true } } },
    },
  })

  const anonymous = await invoke(harness.server, { method: 'GET', url: STATUS_URL })

  assert.equal(anonymous.statusCode, 401)
  assert.deepEqual(anonymous.json, { error: 'session_invalide' })
})
