import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentOperationClient } from '../src/operation-client.mjs'

const IDENTITY = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
  clientCertificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
})
const CONFIGURATION = Object.freeze({ central: Object.freeze({ baseUrl: 'https://localhost:8443' }) })
const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const EVENT = Object.freeze({
  phase: 'staging',
  percent: 40,
  code: 'artifact.staged',
  message: 'Artefact préparé.',
  observedVersion: '1.0.0',
})

function fakeRequest({ statusCode = 200, body = '', contentType = 'application/json; charset=utf-8' } = {}) {
  const calls = []
  const writes = []
  const request = (options, onResponse) => {
    calls.push(options)
    const response = {
      statusCode,
      headers: contentType === null ? {} : { 'content-type': contentType },
      on(event, handler) { if (event === 'data' && body.length > 0) handler(Buffer.from(body)); return response },
      once(event, handler) { if (event === 'end') queueMicrotask(handler); return response },
    }
    queueMicrotask(() => onResponse(response))
    return {
      once() { return this },
      write(chunk) { writes.push(String(chunk)) },
      end: () => undefined,
      destroy: () => undefined,
    }
  }
  return { calls, writes, request }
}

test('renewLease appelle la route mTLS de lease avec le certificat client et retourne l échéance', async () => {
  const { calls, request } = fakeRequest({
    statusCode: 200,
    body: JSON.stringify({ operationId: OPERATION_ID, lease: { expiresAt: '2030-01-15T12:00:00.000Z' } }),
  })
  const client = createAgentOperationClient({ loadIdentity: () => IDENTITY, request })

  assert.deepEqual(await client.renewLease({ configuration: CONFIGURATION, operationId: OPERATION_ID }), {
    operationId: OPERATION_ID,
    lease: { expiresAt: '2030-01-15T12:00:00.000Z' },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].path, `/api/agent/v1/mtls/operations/${OPERATION_ID}/lease`)
  assert.equal(calls[0].cert, IDENTITY.clientCertificatePem)
  assert.equal(calls[0].key, IDENTITY.privateKeyPem)
  assert.equal(calls[0].ca, IDENTITY.caCertificatePem)
  assert.equal(calls[0].rejectUnauthorized, true)
  assert.equal(calls[0].minVersion, 'TLSv1.3')
})

test('reportEvent transmet uniquement les cinq champs bornés et accepte 202', async () => {
  const { calls, writes, request } = fakeRequest({
    statusCode: 202,
    body: JSON.stringify({ operationId: OPERATION_ID, phase: 'staging', percent: 40, code: 'artifact.staged' }),
  })
  const client = createAgentOperationClient({ loadIdentity: () => IDENTITY, request })

  assert.deepEqual(await client.reportEvent({
    configuration: CONFIGURATION, operationId: OPERATION_ID, event: { ...EVENT, secret: 'ignore-moi' },
  }), {
    operationId: OPERATION_ID,
    phase: 'staging',
    percent: 40,
    code: 'artifact.staged',
  })
  assert.equal(calls[0].path, `/api/agent/v1/mtls/operations/${OPERATION_ID}/events`)
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(writes[0]), EVENT)
})

test('les routes mTLS d opération refusent un identifiant, un événement ou une réponse invalides', async () => {
  const { calls, request } = fakeRequest({ statusCode: 409, body: JSON.stringify({ error: 'lease_invalide_ou_expiree' }) })
  const client = createAgentOperationClient({ loadIdentity: () => IDENTITY, request })

  for (const call of [
    () => client.renewLease({ configuration: CONFIGURATION, operationId: 'pas-un-uuid' }),
    () => client.reportEvent({ configuration: CONFIGURATION, operationId: OPERATION_ID, event: { phase: 'staging' } }),
    () => client.renewLease({ configuration: CONFIGURATION, operationId: OPERATION_ID }),
    () => client.reportEvent({ configuration: CONFIGURATION, operationId: OPERATION_ID, event: EVENT }),
  ]) {
    await assert.rejects(call(), (error) => {
      assert.equal(error.code, 'MLC_AGENT_OPERATION_UNAVAILABLE')
      assert.equal(error.message, 'Opération mlc-agent indisponible.')
      assert.doesNotMatch(String(error.stack), /lease_invalide_ou_expiree|pas-un-uuid/)
      return true
    })
  }
  assert.equal(calls.length, 2)
})
