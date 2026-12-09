import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function mtlsAuthenticator(device, calls = []) {
  return {
    async authenticate() {
      calls.push('authenticate')
      return { configured: true, device }
    },
  }
}

test('le poll mTLS réclame une opération pour le device authentifié et répond 204 sans tâche', async () => {
  const claims = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: mtlsAuthenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-poll-001' }),
    operationRepository: {
      async expireLeases() { claims.push(['expireLeases']) },
      async claim(input) {
        claims.push(['claim', input])
        return null
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/poll`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    assert.equal(response.status, 204)
    assert.equal(await response.text(), '')
  })

  assert.deepEqual(claims, [
    ['expireLeases'],
    ['claim', { deviceId: DEVICE_ID, leaseOwner: `device:${DEVICE_ID}`, leaseDurationMilliseconds: 30000 }],
  ])
})

test('le poll mTLS refuse Bearer avant toute authentification et exige un certificat client', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: mtlsAuthenticator(null, calls),
    operationRepository: {
      async claim() {
        calls.push('claim')
        return null
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const bearer = await fetch(`${baseUrl}/api/agent/v1/mtls/poll`, {
      method: 'POST',
      body: '{}',
      headers: { authorization: `Bearer ${'a'.repeat(43)}`, 'content-type': 'application/json' },
    })
    assert.equal(bearer.status, 401)
    assert.deepEqual(await bearer.json(), { error: 'mtls_requis' })

    const anonymous = await fetch(`${baseUrl}/api/agent/v1/mtls/poll`, {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    })
    assert.equal(anonymous.status, 401)
    assert.deepEqual(await anonymous.json(), { error: 'mtls_requis' })
  })

  assert.deepEqual(calls, ['authenticate'])
})

test('le poll mTLS répond 503 lorsque l authentificateur mTLS n est pas configuré', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    operationRepository: { async claim() { return null } },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/poll`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'mtls_indisponible' })
  })
})

test('le poll mTLS retourne la tâche réclamée sans exposer de secret', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: mtlsAuthenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-poll-001' }),
    operationRepository: {
      async claim() {
        return {
          id: '22222222-2222-4222-8222-222222222222',
          leaseExpiresAt: '2030-01-15T12:00:00.000Z',
          adapterKind: 'companion-runtime',
          action: 'precheck',
        }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/poll`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      operationId: '22222222-2222-4222-8222-222222222222',
      lease: { expiresAt: '2030-01-15T12:00:00.000Z' },
      adapter: 'companion-runtime',
      action: 'precheck',
    })
  })
})
