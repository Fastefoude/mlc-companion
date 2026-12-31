import test from 'node:test'
import assert from 'node:assert/strict'
import { createServerComTelemetryClient } from '../src/telemetry-client.mjs'

const IDENTITY = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
  clientCertificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
})
const CONFIGURATION = Object.freeze({ central: Object.freeze({ baseUrl: 'https://localhost:8443' }) })
const TELEMETRY = Object.freeze({
  formatVersion: 1,
  collectedAt: '2030-01-15T12:00:00.000Z',
  host: 'companion-01',
  services: Object.freeze({ companion: Object.freeze({ state: 'running' }) }),
  health: Object.freeze({ state: 'ok' }),
  variables: Object.freeze({ scene: 'opening' }),
  errors: Object.freeze([]),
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
      end() {},
      destroy() {},
    }
  }
  return { calls, writes, request }
}

test('annonce utilise le transport mTLS et ne reconnaît que le succès effectif', async () => {
  const central = fakeRequest({ statusCode: 204 })
  const identity = { ...IDENTITY, privateKeyPem: ['-----BEGIN PRIVATE KEY-----', 'fixture', '-----END PRIVATE KEY-----', ''].join('\n') }
  const client = createServerComTelemetryClient({ loadIdentity: () => identity, request: central.request })
  assert.deepEqual(await client.announceRebootDestination({ configuration: CONFIGURATION, host: '10.0.0.5' }), { accepted: true })
  assert.equal(central.calls[0].path, '/api/agent/v1/mtls/reboot-destination')
  assert.equal(central.calls[0].rejectUnauthorized, true)
  assert.equal(central.calls[0].minVersion, 'TLSv1.3')
  assert.deepEqual(JSON.parse(central.writes[0]), { host: '10.0.0.5' })
  const failed = createServerComTelemetryClient({ loadIdentity: () => identity, request: fakeRequest({ statusCode: 409 }).request })
  await assert.rejects(failed.announceRebootDestination({ configuration: CONFIGURATION, host: '10.0.0.5' }))
  const pending = createServerComTelemetryClient({ loadIdentity: () => identity, request: fakeRequest({ statusCode: 202 }).request })
  await assert.rejects(pending.announceRebootDestination({ configuration: CONFIGURATION, host: '10.0.0.5' }))
})

test('createServerComTelemetryClient lit strictement ServerCOM puis publie le même contrat par mTLS TLS 1.3', async () => {
  const local = fakeRequest({ body: JSON.stringify(TELEMETRY) })
  const central = fakeRequest({ statusCode: 202, body: '' })
  const client = createServerComTelemetryClient({
    loadIdentity: () => IDENTITY,
    localRequest: local.request,
    request: central.request,
  })

  assert.deepEqual(await client.publish({ configuration: CONFIGURATION }), { accepted: true })
  assert.deepEqual(local.calls, [{
    protocol: 'http:',
    hostname: '127.0.0.1',
    port: 3110,
    method: 'GET',
    path: '/api/telemetry/v1/status',
    headers: { accept: 'application/json' },
  }])
  assert.equal(central.calls.length, 1)
  assert.equal(central.calls[0].method, 'POST')
  assert.equal(central.calls[0].path, '/api/agent/v1/mtls/status')
  assert.equal(central.calls[0].hostname, 'localhost')
  assert.equal(central.calls[0].port, '8443')
  assert.equal(central.calls[0].cert, IDENTITY.clientCertificatePem)
  assert.equal(central.calls[0].key, IDENTITY.privateKeyPem)
  assert.equal(central.calls[0].ca, IDENTITY.caCertificatePem)
  assert.equal(central.calls[0].rejectUnauthorized, true)
  assert.equal(central.calls[0].minVersion, 'TLSv1.3')
  assert.equal(central.calls[0].headers.authorization, undefined)
  assert.deepEqual(JSON.parse(central.writes[0]), TELEMETRY)
})

test('createServerComTelemetryClient refuse avant publication un contrat local invalide ou une redirection', async () => {
  for (const fixture of [
    { statusCode: 302, body: '' },
    { statusCode: 200, body: JSON.stringify({ ...TELEMETRY, extra: 'refusé' }) },
    { statusCode: 200, body: JSON.stringify({ ...TELEMETRY, host: '' }) },
    { statusCode: 200, body: JSON.stringify({ ...TELEMETRY, errors: ['x'.repeat(4097)] }) },
  ]) {
    const local = fakeRequest(fixture)
    const central = fakeRequest({ statusCode: 202 })
    const client = createServerComTelemetryClient({
      loadIdentity: () => IDENTITY,
      localRequest: local.request,
      request: central.request,
    })

    await assert.rejects(client.publish({ configuration: CONFIGURATION }), (error) => {
      assert.equal(error.code, 'MLC_AGENT_TELEMETRY_UNAVAILABLE')
      assert.equal(error.message, 'Télémétrie mlc-agent indisponible.')
      assert.doesNotMatch(String(error.stack), /extra|x{20}/)
      return true
    })
    assert.equal(central.calls.length, 0)
  }
})

test('createServerComTelemetryClient refuse une configuration ou identité invalide avant tout appel réseau', async () => {
  const local = fakeRequest({ body: JSON.stringify(TELEMETRY) })
  const central = fakeRequest({ statusCode: 202 })
  const client = createServerComTelemetryClient({
    loadIdentity: () => IDENTITY,
    localRequest: local.request,
    request: central.request,
  })

  await assert.rejects(client.publish({ configuration: { central: { baseUrl: 'http://localhost:8443' } } }), { code: 'MLC_AGENT_TELEMETRY_UNAVAILABLE' })
  const missingIdentity = createServerComTelemetryClient({
    loadIdentity: () => { throw new Error('secret') },
    localRequest: local.request,
    request: central.request,
  })
  await assert.rejects(missingIdentity.publish({ configuration: CONFIGURATION }), { code: 'MLC_AGENT_TELEMETRY_UNAVAILABLE' })
  assert.equal(local.calls.length, 0)
  assert.equal(central.calls.length, 0)
})

test('createServerComTelemetryClient borne la réponse locale et refuse les statuts centraux non attendus', async () => {
  const oversized = fakeRequest({ body: JSON.stringify({ ...TELEMETRY, variables: { value: 'x'.repeat(70_000) } }) })
  const central = fakeRequest({ statusCode: 202 })
  const oversizedClient = createServerComTelemetryClient({
    loadIdentity: () => IDENTITY,
    localRequest: oversized.request,
    request: central.request,
  })
  await assert.rejects(oversizedClient.publish({ configuration: CONFIGURATION }), { code: 'MLC_AGENT_TELEMETRY_UNAVAILABLE' })
  assert.equal(central.calls.length, 0)

  const local = fakeRequest({ body: JSON.stringify(TELEMETRY) })
  const refused = fakeRequest({ statusCode: 302, body: 'redirect' })
  const client = createServerComTelemetryClient({
    loadIdentity: () => IDENTITY,
    localRequest: local.request,
    request: refused.request,
  })
  await assert.rejects(client.publish({ configuration: CONFIGURATION }), { code: 'MLC_AGENT_TELEMETRY_UNAVAILABLE' })
})

test('createServerComTelemetryClient annote exclusivement des catégories télémétrie fermées', async () => {
  const failingRequest = (error) => (options, onResponse) => ({
    once(event, handler) {
      if (event === 'error') queueMicrotask(() => handler(error))
      return this
    },
    end() {},
    destroy() {},
  })
  const cases = [
    {
      name: 'configuration',
      client: () => createServerComTelemetryClient({ loadIdentity: () => IDENTITY }),
      options: { configuration: { central: { baseUrl: 'http://central.invalid' } } },
      expected: { category: 'configuration' },
    },
    {
      name: 'identity',
      client: () => createServerComTelemetryClient({ loadIdentity: () => { throw new Error('fixture-token') } }),
      options: { configuration: CONFIGURATION },
      expected: { category: 'identity' },
    },
    {
      name: 'collecte locale',
      client: () => createServerComTelemetryClient({
        loadIdentity: () => IDENTITY,
        localRequest: failingRequest(new Error('http://127.0.0.1/sensitive')),
        request: fakeRequest().request,
      }),
      options: { configuration: CONFIGURATION },
      expected: { category: 'local_collection' },
    },
    {
      name: 'réponse HTTP',
      client: () => createServerComTelemetryClient({
        loadIdentity: () => IDENTITY,
        localRequest: fakeRequest({ body: JSON.stringify(TELEMETRY) }).request,
        request: fakeRequest({ statusCode: 503 }).request,
      }),
      options: { configuration: CONFIGURATION },
      expected: { category: 'http_response', httpStatus: 503 },
    },
    {
      name: 'TLS transport',
      client: () => createServerComTelemetryClient({
        loadIdentity: () => IDENTITY,
        localRequest: fakeRequest({ body: JSON.stringify(TELEMETRY) }).request,
        request: failingRequest(Object.assign(new Error('certificate=fixture-cert'), { code: 'CERT_HAS_EXPIRED' })),
      }),
      options: { configuration: CONFIGURATION },
      expected: { category: 'tls_transport' },
    },
    {
      name: 'indéterminé',
      client: () => createServerComTelemetryClient({
        loadIdentity: () => IDENTITY,
        localRequest: fakeRequest({ body: JSON.stringify(TELEMETRY) }).request,
        request: () => { throw new Error('fixture-token') },
      }),
      options: { configuration: CONFIGURATION },
      expected: { category: 'indeterminate' },
    },
  ]

  for (const fixture of cases) {
    await assert.rejects(fixture.client().publish(fixture.options), (error) => {
      assert.equal(error.code, 'MLC_AGENT_TELEMETRY_UNAVAILABLE', fixture.name)
      assert.deepEqual(error.telemetryFailure, fixture.expected, fixture.name)
      assert.doesNotMatch(JSON.stringify(error), /fixture-token|sensitive|fixture-cert|central\.invalid/i)
      return true
    })
  }
})
