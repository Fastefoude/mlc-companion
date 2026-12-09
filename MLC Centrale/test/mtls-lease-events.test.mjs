import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const EVENT = Object.freeze({
  phase: 'staging',
  percent: 40,
  code: 'artifact.staged',
  message: 'Artefact préparé.',
  observedVersion: '1.0.0',
})

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function authenticator(device, calls) {
  return {
    async authenticate() {
      calls.push('authenticate')
      return { configured: true, device }
    },
  }
}

function post(baseUrl, path, body) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('le renouvellement de lease mTLS délègue l opération au device authentifié', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-lease-001' }, calls),
    operationRepository: {
      async renewLease(input) {
        calls.push(['renewLease', input])
        return { id: OPERATION_ID, leaseExpiresAt: '2030-01-15T12:00:00.000Z' }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await post(baseUrl, `/api/agent/v1/mtls/operations/${OPERATION_ID}/lease`, {})
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { operationId: OPERATION_ID, lease: { expiresAt: '2030-01-15T12:00:00.000Z' } })
  })

  assert.deepEqual(calls, [
    'authenticate',
    ['renewLease', { operationId: OPERATION_ID, deviceId: DEVICE_ID, leaseOwner: `device:${DEVICE_ID}`, leaseDurationMilliseconds: 30000 }],
  ])
})

test('le renouvellement de lease mTLS répond 409 lorsque la lease est invalide ou expirée', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-lease-001' }, []),
    operationRepository: { async renewLease() { return null } },
  })

  await withServer(server, async (baseUrl) => {
    const response = await post(baseUrl, `/api/agent/v1/mtls/operations/${OPERATION_ID}/lease`, {})
    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), { error: 'lease_invalide_ou_expiree' })

    const extra = await post(baseUrl, `/api/agent/v1/mtls/operations/${OPERATION_ID}/lease`, { operationId: OPERATION_ID })
    assert.equal(extra.status, 400)
    assert.deepEqual(await extra.json(), { error: 'requete_invalide' })
  })
})

test('la remontée d événement mTLS exige un certificat client et délègue un événement borné', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-lease-001' }, calls),
    operationRepository: {
      async recordAgentEvent(input) {
        calls.push(['recordAgentEvent', input])
        return { operationId: OPERATION_ID, phase: EVENT.phase, percent: EVENT.percent, code: EVENT.code }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const bearer = await fetch(`${baseUrl}/api/agent/v1/mtls/operations/${OPERATION_ID}/events`, {
      method: 'POST',
      headers: { authorization: `Bearer ${'a'.repeat(43)}`, 'content-type': 'application/json' },
      body: JSON.stringify(EVENT),
    })
    assert.equal(bearer.status, 401)
    assert.deepEqual(await bearer.json(), { error: 'mtls_requis' })

    const invalid = await post(baseUrl, `/api/agent/v1/mtls/operations/${OPERATION_ID}/events`, { phase: 'staging' })
    assert.equal(invalid.status, 400)
    assert.deepEqual(await invalid.json(), { error: 'requete_invalide' })

    const accepted = await post(baseUrl, `/api/agent/v1/mtls/operations/${OPERATION_ID}/events`, EVENT)
    assert.equal(accepted.status, 202)
    assert.deepEqual(await accepted.json(), {
      operationId: OPERATION_ID, phase: 'staging', percent: 40, code: 'artifact.staged',
    })
  })

  assert.deepEqual(calls, [
    'authenticate',
    'authenticate',
    ['recordAgentEvent', {
      operationId: OPERATION_ID,
      deviceId: DEVICE_ID,
      leaseOwner: `device:${DEVICE_ID}`,
      ...EVENT,
    }],
  ])
})

test('les routes mTLS de lease et événements refusent un appareil non authentifié et signalent l absence de configuration', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator(null, []),
    operationRepository: { async renewLease() { return null }, async recordAgentEvent() { return null } },
  })
  const bare = createHealthServer({
    database: { ping: async () => true },
    operationRepository: { async renewLease() { return null }, async recordAgentEvent() { return null } },
  })

  await withServer(server, async (baseUrl) => {
    for (const suffix of ['lease', 'events']) {
      const response = await post(baseUrl, `/api/agent/v1/mtls/operations/${OPERATION_ID}/${suffix}`, EVENT)
      assert.equal(response.status, 401)
      assert.deepEqual(await response.json(), { error: 'mtls_requis' })
    }
  })

  await withServer(bare, async (baseUrl) => {
    for (const suffix of ['lease', 'events']) {
      const response = await post(baseUrl, `/api/agent/v1/mtls/operations/${OPERATION_ID}/${suffix}`, EVENT)
      assert.equal(response.status, 503)
      assert.deepEqual(await response.json(), { error: 'mtls_indisponible' })
    }
  })
})
