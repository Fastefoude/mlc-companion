import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const PAYLOAD = Buffer.from('artefact-binaire-mlc', 'utf8')
const SHA256 = 'a'.repeat(64)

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

function artifactStore(onOpen) {
  return {
    async openVerifiedReadStream(input) {
      if (onOpen) return await onOpen(input)
      return { byteSize: PAYLOAD.length, stream: Readable.from([PAYLOAD]) }
    },
  }
}

const AUTHORIZED = {
  artifact: { id: '33333333-3333-4333-8333-333333333333', storageKey: 'storage/key', sha256: SHA256, byteSize: PAYLOAD.length, version: '1' },
}

test('le téléchargement d artefact mTLS diffuse le binaire autorisé avec ses en-têtes de contrôle', async () => {
  const calls = []
  let opened = null
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-artifact-001' }, calls),
    operationRepository: {
      async authorizeArtifactDownload(input) {
        calls.push(['authorizeArtifactDownload', input])
        return AUTHORIZED
      },
    },
    artifactStore: artifactStore((input) => {
      opened = input
      return { byteSize: PAYLOAD.length, stream: Readable.from([PAYLOAD]) }
    }),
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/operations/${OPERATION_ID}/artifact`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/octet-stream')
    assert.equal(response.headers.get('content-length'), String(PAYLOAD.length))
    assert.equal(response.headers.get('x-mlc-artifact-sha256'), SHA256)
    assert.equal(response.headers.get('x-mlc-artifact-version'), '1')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), PAYLOAD)
  })

  assert.deepEqual(calls, [
    'authenticate',
    ['authorizeArtifactDownload', {
      operationId: OPERATION_ID,
      deviceId: DEVICE_ID,
      leaseOwner: `device:${DEVICE_ID}`,
    }],
  ])
  assert.deepEqual(opened, { storageKey: 'storage/key', sha256: SHA256, byteSize: PAYLOAD.length })
})

test('le téléchargement d artefact mTLS refuse Bearer avant authentification et exige un certificat client', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator(null, calls),
    operationRepository: { async authorizeArtifactDownload() { calls.push('authorize'); return AUTHORIZED } },
    artifactStore: artifactStore(),
  })

  await withServer(server, async (baseUrl) => {
    const bearer = await fetch(`${baseUrl}/api/agent/v1/mtls/operations/${OPERATION_ID}/artifact`, {
      headers: { authorization: `Bearer ${'a'.repeat(43)}` },
    })
    assert.equal(bearer.status, 401)
    assert.deepEqual(await bearer.json(), { error: 'mtls_requis' })

    const anonymous = await fetch(`${baseUrl}/api/agent/v1/mtls/operations/${OPERATION_ID}/artifact`)
    assert.equal(anonymous.status, 401)
    assert.deepEqual(await anonymous.json(), { error: 'mtls_requis' })
  })

  assert.deepEqual(calls, ['authenticate'])
})

test('le téléchargement d artefact mTLS répond 503 sans configuration et 409 sans autorisation', async () => {
  const bare = createHealthServer({
    database: { ping: async () => true },
    operationRepository: { async authorizeArtifactDownload() { return AUTHORIZED } },
    artifactStore: artifactStore(),
  })
  const denied = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-artifact-001' }, []),
    operationRepository: { async authorizeArtifactDownload() { return null } },
    artifactStore: artifactStore(),
  })
  const broken = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: authenticator({ id: DEVICE_ID, devicePublicId: 'mlc-agent-artifact-001' }, []),
    operationRepository: { async authorizeArtifactDownload() { return AUTHORIZED } },
    artifactStore: artifactStore(() => { throw new Error('storage indisponible') }),
  })

  await withServer(bare, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/operations/${OPERATION_ID}/artifact`)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'mtls_indisponible' })
  })
  await withServer(denied, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/operations/${OPERATION_ID}/artifact`)
    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), { error: 'artefact_indisponible_ou_lease_invalide' })
  })
  await withServer(broken, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/mtls/operations/${OPERATION_ID}/artifact`)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'artefact_indisponible' })
  })
})
