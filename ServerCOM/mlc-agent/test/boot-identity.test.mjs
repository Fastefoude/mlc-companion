import test from 'node:test'
import assert from 'node:assert/strict'
import { createBootIdentity } from '../src/boot-identity.mjs'
import { createServerComTelemetryClient } from '../src/telemetry-client.mjs'

const IDENTITY = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n',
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
  variables: Object.freeze({ scene: 'opening', systemBootedAt: '2030-01-01T00:00:00.000Z' }),
  errors: Object.freeze([]),
})

function fakeRequest({ statusCode = 200, body = '' } = {}) {
  const writes = []
  const request = (options, onResponse) => {
    const response = {
      statusCode,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      on(event, handler) { if (event === 'data' && body.length > 0) handler(Buffer.from(body)); return response },
      once(event, handler) { if (event === 'end') queueMicrotask(handler); return response },
    }
    queueMicrotask(() => onResponse(response))
    return { once() { return this }, write(chunk) { writes.push(String(chunk)) }, end() {}, destroy() {} }
  }
  return { writes, request }
}

test('le producteur publie le bootId noyau stable avec le rapport mTLS sans dériver systemBootedAt', async () => {
  const local = fakeRequest({ body: JSON.stringify(TELEMETRY) })
  const central = fakeRequest({ statusCode: 202 })
  const client = createServerComTelemetryClient({
    loadIdentity: () => IDENTITY,
    localRequest: local.request,
    request: central.request,
    bootIdentity: createBootIdentity({ readText: async () => 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA\n' }),
  })

  await client.publish({ configuration: CONFIGURATION })
  assert.deepEqual(JSON.parse(central.writes[0]).variables, {
    scene: 'opening',
    systemBootedAt: '2030-01-01T00:00:00.000Z',
    bootId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  })
})

test('le lecteur bootId refuse fermé une valeur absente ou non stable', async () => {
  for (const value of ['', '2030-01-01T00:00:00.000Z', 'not-a-boot-id']) {
    await assert.rejects(createBootIdentity({ readText: async () => value }).read(), { code: 'MLC_AGENT_BOOT_ID_UNAVAILABLE' })
  }
})
