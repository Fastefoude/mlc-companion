import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import 'reflect-metadata'
import { Pkcs10CertificateRequestGenerator, cryptoProvider } from '@peculiar/x509'
import { createHealthServer } from '../src/http-server.mjs'

cryptoProvider.set(webcrypto)

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DEVICE_ID = '11111111-1111-4111-8111-111111111111'

async function createValidCsrPem() {
  const keys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const csr = await Pkcs10CertificateRequestGenerator.create({
    name: `CN=mlc-agent-${DEVICE_ID}`,
    keys,
    signingAlgorithm: ED25519,
  }, webcrypto)
  return csr.toString('pem')
}

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('la verticale HTTP mTLS autorise l identité injectée et refuse explicitement Bearer', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: {
      authenticate: async (request) => {
        calls.push(request.headers.authorization)
        return { configured: true, device: { id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-mtls-001' } }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const accepted = await fetch(`${baseUrl}/api/agent/v1/mtls/identity`)
    assert.equal(accepted.status, 200)
    assert.deepEqual(await accepted.json(), { deviceId: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-mtls-001' })

    const rejected = await fetch(`${baseUrl}/api/agent/v1/mtls/identity`, {
      headers: { Authorization: `Bearer ${'a'.repeat(43)}` },
    })
    assert.equal(rejected.status, 401)
    assert.deepEqual(await rejected.json(), { error: 'mtls_requis' })
  })

  assert.deepEqual(calls, [undefined])
})

test('la route mTLS de renouvellement refuse une requête sans CSR valide avant tout service', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: {
      authenticate: async () => {
        calls.push('authenticate')
        return { configured: true, device: { id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-mtls-001' } }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/certificates/renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'requete_invalide' })
  })

  assert.deepEqual(calls, ['authenticate'])
})

test('la route de renouvellement mTLS refuse explicitement Bearer avant toute authentification', async () => {
  let calls = 0
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: {
      authenticate: async () => {
        calls += 1
        return { configured: true, device: { id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-mtls-001' } }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/certificates/renew`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${'a'.repeat(43)}` },
    })
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'mtls_requis' })
  })

  assert.equal(calls, 0)
})

test('la route de renouvellement mTLS transmet une CSR Ed25519 valide au service injecté', async () => {
  const renewals = []
  const csrPem = await createValidCsrPem()
  const issued = {
    certificateId: '33333333-3333-4333-8333-333333333333',
    certificatePem: '-----BEGIN CERTIFICATE-----\nrenewed\n-----END CERTIFICATE-----\n',
    caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
    serialHex: 'a'.repeat(32),
    subjectAltName: `URI:urn:mlc:device:${DEVICE_ID}`,
    notBefore: '2030-01-15T12:00:00.000Z',
    notAfter: '2030-04-15T12:00:00.000Z',
  }
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: {
      authenticate: async () => ({ configured: true, device: { id: DEVICE_ID, devicePublicId: 'mlc-agent-mtls-001' } }),
    },
    certificateRenewalService: {
      renew: async (input) => {
        renewals.push(input)
        return issued
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/certificates/renew`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csrPem }),
    })
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), issued)
  })

  assert.deepEqual(renewals, [{ deviceId: DEVICE_ID, csrPem }])
})

test('la verticale HTTP mTLS distingue le service indisponible de l identité non authentifiée', async () => {
  const unavailable = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: false, device: null }) },
  })
  const unauthenticated = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: null }) },
  })

  await withServer(unavailable, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/identity`)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'mtls_indisponible' })
  })
  await withServer(unauthenticated, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/identity`)
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'mtls_requis' })
  })
})
