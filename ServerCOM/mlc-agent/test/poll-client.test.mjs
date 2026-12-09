import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentPollClient } from '../src/poll-client.mjs'

const IDENTITY = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
  clientCertificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
})
const CONFIGURATION = Object.freeze({ central: Object.freeze({ baseUrl: 'https://localhost:8443' }) })

function fakeRequest({ statusCode = 204, body = '', contentType = 'application/json; charset=utf-8' } = {}) {
  const calls = []
  const request = (options, onResponse) => {
    calls.push(options)
    const response = {
      statusCode,
      headers: contentType === null ? {} : { 'content-type': contentType },
      on(event, handler) { if (event === 'data' && body.length > 0) handler(Buffer.from(body)); return response },
      once(event, handler) { if (event === 'end') queueMicrotask(handler); return response },
    }
    queueMicrotask(() => onResponse(response))
    return { once() { return this }, end: () => undefined }
  }
  return { calls, request }
}

test('createAgentPollClient interroge le poll mTLS avec le certificat client et retourne 204 sans tâche', async () => {
  const { calls, request } = fakeRequest({ statusCode: 204 })
  const client = createAgentPollClient({ loadIdentity: () => IDENTITY, request })

  assert.deepEqual(await client.poll({ configuration: CONFIGURATION }), { task: null })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].path, '/api/agent/v1/mtls/poll')
  assert.equal(calls[0].hostname, 'localhost')
  assert.equal(calls[0].port, '8443')
  assert.equal(calls[0].cert, IDENTITY.clientCertificatePem)
  assert.equal(calls[0].key, IDENTITY.privateKeyPem)
  assert.equal(calls[0].ca, IDENTITY.caCertificatePem)
  assert.equal(calls[0].rejectUnauthorized, true)
  assert.equal(calls[0].minVersion, 'TLSv1.3')
})

test('createAgentPollClient retourne la tâche réclamée avec un schéma strict', async () => {
  const { request } = fakeRequest({
    statusCode: 200,
    body: JSON.stringify({
      operationId: '22222222-2222-4222-8222-222222222222',
      lease: { expiresAt: '2030-01-15T12:00:00.000Z' },
      adapter: 'companion-runtime',
      action: 'precheck',
    }),
  })
  const client = createAgentPollClient({ loadIdentity: () => IDENTITY, request })

  assert.deepEqual(await client.poll({ configuration: CONFIGURATION }), {
    task: {
      operationId: '22222222-2222-4222-8222-222222222222',
      lease: { expiresAt: '2030-01-15T12:00:00.000Z' },
      adapter: 'companion-runtime',
      action: 'precheck',
    },
  })
})

const REBOOT_TASK = Object.freeze({
  operationId: '22222222-2222-4222-8222-222222222222',
  lease: { expiresAt: '2030-01-15T12:00:00.000Z' },
  adapter: 'companion-runtime',
  action: 'reboot',
  reboot: {
    intentId: '33333333-3333-4333-8333-333333333333',
    deviceId: '44444444-4444-4444-8444-444444444444',
    executionNonce: 'nonce-execution-0001',
    expiresAt: '2030-01-15T11:59:00.000Z',
    targetDigest: 'b'.repeat(64),
  },
})

test('createAgentPollClient délivre l enveloppe reboot complète et refuse une enveloppe reboot altérée', async () => {
  const { request } = fakeRequest({ statusCode: 200, body: JSON.stringify(REBOOT_TASK) })
  const client = createAgentPollClient({ loadIdentity: () => IDENTITY, request })

  // Sans cette acceptation, une intention reboot livrée par Centrale serait
  // rejetée par le transport et ne pourrait jamais être validée localement.
  assert.deepEqual(await client.poll({ configuration: CONFIGURATION }), { task: REBOOT_TASK })

  const malformed = [
    { ...REBOOT_TASK, reboot: undefined },
    { ...REBOOT_TASK, reboot: { ...REBOOT_TASK.reboot, deviceId: 'pas-un-uuid' } },
    { ...REBOOT_TASK, reboot: { ...REBOOT_TASK.reboot, extra: true } },
    { ...REBOOT_TASK, extra: true },
  ]
  for (const task of malformed) {
    const fixture = fakeRequest({ statusCode: 200, body: JSON.stringify(task) })
    const rejecting = createAgentPollClient({ loadIdentity: () => IDENTITY, request: fixture.request })
    await assert.rejects(rejecting.poll({ configuration: CONFIGURATION }), { code: 'MLC_AGENT_POLL_UNAVAILABLE' })
  }
})

test('createAgentPollClient refuse une réponse non-200/204 ou un schéma inattendu sans exposer le corps', async () => {
  for (const fixture of [
    { statusCode: 401, body: JSON.stringify({ error: 'mtls_requis' }) },
    { statusCode: 200, body: JSON.stringify({ operationId: 'pas-un-uuid' }) },
    { statusCode: 200, body: 'not-json' },
    { statusCode: 204, body: 'inattendu' },
    { statusCode: 200, body: JSON.stringify({ operationId: '22222222-2222-4222-8222-222222222222', lease: { expiresAt: '2030-01-15T12:00:00.000Z' }, adapter: 'companion-runtime', action: 'precheck' }), contentType: null },
  ]) {
    const { request } = fakeRequest(fixture)
    const client = createAgentPollClient({ loadIdentity: () => IDENTITY, request })
    await assert.rejects(client.poll({ configuration: CONFIGURATION }), (error) => {
      assert.equal(error.code, 'MLC_AGENT_POLL_UNAVAILABLE')
      assert.equal(error.message, 'Poll mlc-agent indisponible.')
      assert.doesNotMatch(String(error.stack), /mtls_requis|not-json|pas-un-uuid/)
      return true
    })
  }
})

test('createAgentPollClient refuse une configuration ou une identité absente avant toute requête', async () => {
  const { calls, request } = fakeRequest()
  const client = createAgentPollClient({ loadIdentity: () => IDENTITY, request })

  await assert.rejects(client.poll({ configuration: { central: { baseUrl: 'http://localhost:8443' } } }), { code: 'MLC_AGENT_POLL_UNAVAILABLE' })
  await assert.rejects(client.poll({}), { code: 'MLC_AGENT_POLL_UNAVAILABLE' })

  const missingIdentity = createAgentPollClient({ loadIdentity: () => { throw new Error('secret') }, request })
  await assert.rejects(missingIdentity.poll({ configuration: CONFIGURATION }), { code: 'MLC_AGENT_POLL_UNAVAILABLE' })
  assert.equal(calls.length, 0)
})
