import test from 'node:test'
import assert from 'node:assert/strict'
import { createMlcAgentRuntime } from '../src/runtime.mjs'
import { createServerComTelemetryClient } from '../src/telemetry-client.mjs'

test('le runtime émet reboot_executed post-boot via le client télémétrie avec le bootId runtime expurgé', async () => {
  const emitted = []
  const timers = { setTimeout() { return { unref() {} } }, clearTimeout() {} }
  const runtime = createMlcAgentRuntime({
    configuration: Object.freeze({ formatVersion: 1, enabled: true, rebootEnabled: false, central: Object.freeze({ baseUrl: 'https://mlc-central.invalid' }), device: null }),
    bootstrapExists: () => false,
    bootIdentity: { read: async () => '33333333-3333-4333-8333-333333333333' },
    createLoop: () => ({ async runOnce() {} }),
    createTelemetry: () => ({ async publish() {}, async publishEvents(input) { emitted.push(input); return { accepted: true } } }),
    createId: () => '22222222-2222-4222-8222-222222222222',
    now: () => new Date('2030-01-15T12:00:00.000Z'),
    timers,
    logger: { info() {} },
  })

  await runtime.start()
  assert.deepEqual(emitted, [{
    configuration: { formatVersion: 1, enabled: true, rebootEnabled: false, central: { baseUrl: 'https://mlc-central.invalid' }, device: null },
    events: [{ eventId: '22222222-2222-4222-8222-222222222222', type: 'reboot_executed', occurredAt: '2030-01-15T12:00:00.000Z', payload: { bootId: '33333333-3333-4333-8333-333333333333' } }],
  }])
  assert.doesNotMatch(JSON.stringify(emitted), /token|code|key|path/i)
})

test('le client d’événements rejette un payload sensible avant toute requête mTLS', async () => {
  let requests = 0
  const client = createServerComTelemetryClient({
    loadIdentity: () => ({
      privateKeyPem: '-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n',
      clientCertificatePem: '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n',
      caCertificatePem: '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n',
    }),
    request() { requests += 1; throw new Error('request must not run') },
  })

  await assert.rejects(client.publishEvents({
    configuration: { central: { baseUrl: 'https://mlc-central.invalid' } },
    events: [{ eventId: '22222222-2222-4222-8222-222222222222', type: 'reboot_executed', occurredAt: '2030-01-15T12:00:00.000Z', payload: { token: 'never-send' } }],
  }), { code: 'MLC_AGENT_TELEMETRY_UNAVAILABLE' })
  assert.equal(requests, 0)
})
