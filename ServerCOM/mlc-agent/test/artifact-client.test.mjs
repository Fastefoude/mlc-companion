import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAgentArtifactClient } from '../src/artifact-client.mjs'

const IDENTITY = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
  clientCertificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
})
const CONFIGURATION = Object.freeze({ central: Object.freeze({ baseUrl: 'https://localhost:8443' }) })
const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const PAYLOAD = Buffer.from('artefact-binaire-mlc', 'utf8')
const SHA256 = createHash('sha256').update(PAYLOAD).digest('hex')

function fakeRequest({ statusCode = 200, headers = {}, chunks = [PAYLOAD] } = {}) {
  const calls = []
  const request = (options, onResponse) => {
    calls.push(options)
    const response = {
      statusCode,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(PAYLOAD.length),
        'x-mlc-artifact-sha256': SHA256,
        'x-mlc-artifact-version': '1',
        ...headers,
      },
      on(event, handler) {
        if (event === 'data') for (const chunk of chunks) handler(chunk)
        return response
      },
      once(event, handler) {
        if (event === 'end') queueMicrotask(handler)
        return response
      },
    }
    queueMicrotask(() => onResponse(response))
    return { once() { return this }, end: () => undefined, destroy: () => undefined }
  }
  return { calls, request }
}

async function withStaging(work) {
  const stagingDirectory = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-agent-artifact-'))
  try {
    await work(stagingDirectory)
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true })
  }
}

test('download écrit l artefact vérifié dans le staging et retourne son intégrité', async () => {
  await withStaging(async (stagingDirectory) => {
    const { calls, request } = fakeRequest()
    const client = createAgentArtifactClient({ loadIdentity: () => IDENTITY, request })

    assert.deepEqual(await client.download({
      configuration: CONFIGURATION,
      operationId: OPERATION_ID,
      stagingDirectory,
    }), { sha256: SHA256, byteSize: PAYLOAD.length, artifactPath: path.join(stagingDirectory, `artifact-${OPERATION_ID}`) })

    const written = await readFile(path.join(stagingDirectory, `artifact-${OPERATION_ID}`))
    assert.deepEqual(written, PAYLOAD)
    assert.deepEqual(await readdir(stagingDirectory), [`artifact-${OPERATION_ID}`])

    assert.equal(calls[0].method, 'GET')
    assert.equal(calls[0].path, `/api/agent/v1/mtls/operations/${OPERATION_ID}/artifact`)
    assert.equal(calls[0].cert, IDENTITY.clientCertificatePem)
    assert.equal(calls[0].ca, IDENTITY.caCertificatePem)
    assert.equal(calls[0].rejectUnauthorized, true)
    assert.equal(calls[0].minVersion, 'TLSv1.3')
  })
})

test('download refuse un artefact dont le hash, la taille ou le statut divergent sans rien laisser en staging', async () => {
  await withStaging(async (stagingDirectory) => {
    for (const fixture of [
      fakeRequest({ headers: { 'x-mlc-artifact-sha256': 'b'.repeat(64) } }),
      fakeRequest({ chunks: [PAYLOAD, Buffer.from('-tronque')] }),
      fakeRequest({ chunks: [Buffer.from('court', 'utf8')], headers: { 'content-length': String(PAYLOAD.length), 'x-mlc-artifact-sha256': createHash('sha256').update('court').digest('hex') } }),
      fakeRequest({ statusCode: 409, headers: { 'content-type': 'application/json' }, chunks: [Buffer.from(JSON.stringify({ error: 'artefact_indisponible_ou_lease_invalide' }))] }),
      fakeRequest({ headers: { 'content-type': 'application/json' } }),
      fakeRequest({ headers: { 'content-length': '999999999' } }),
    ]) {
      const client = createAgentArtifactClient({ loadIdentity: () => IDENTITY, request: fixture.request })
      await assert.rejects(client.download({
        configuration: CONFIGURATION,
        operationId: OPERATION_ID,
        stagingDirectory,
      }), (error) => {
        assert.equal(error.code, 'MLC_AGENT_ARTIFACT_UNAVAILABLE')
        assert.equal(error.message, 'Artefact mlc-agent indisponible.')
        assert.doesNotMatch(String(error.stack), /artefact_indisponible_ou_lease_invalide/)
        return true
      })
      assert.deepEqual(await readdir(stagingDirectory), [])
    }
  })
})

test('download refuse une configuration, un identifiant ou un staging invalides avant toute requête', async () => {
  const { calls, request } = fakeRequest()
  const client = createAgentArtifactClient({ loadIdentity: () => IDENTITY, request })
  const stagingDirectory = path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-agent-artifact-inexistant')

  for (const call of [
    () => client.download({ configuration: CONFIGURATION, operationId: 'pas-un-uuid', stagingDirectory }),
    () => client.download({ configuration: CONFIGURATION, operationId: OPERATION_ID }),
    () => client.download({ configuration: { central: { baseUrl: 'http://localhost:8443' } }, operationId: OPERATION_ID, stagingDirectory }),
    () => client.download({ configuration: CONFIGURATION, operationId: OPERATION_ID, stagingDirectory }),
  ]) {
    await assert.rejects(call(), { code: 'MLC_AGENT_ARTIFACT_UNAVAILABLE' })
  }
  assert.equal(calls.length, 0)
})
