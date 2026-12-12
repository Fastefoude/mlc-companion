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
    now: () => new Date('2030-01-15T12:00:00.000Z'),
    timers,
    logger: { info() {} },
  })

  await runtime.start()
  assert.deepEqual(emitted, [{
    configuration: { formatVersion: 1, enabled: true, rebootEnabled: false, central: { baseUrl: 'https://mlc-central.invalid' }, device: null },
    events: [{ eventId: '33333333-3333-4333-8333-333333333333', type: 'reboot_executed', occurredAt: '2030-01-15T12:00:00.000Z', payload: { bootId: '33333333-3333-4333-8333-333333333333' } }],
  }])
  assert.doesNotMatch(JSON.stringify(emitted), /token|code|key|path/i)
})


test('le runtime n émet reboot_executed qu une fois par boot et conserve son eventId entre redémarrages', async () => {
  const bootA = '33333333-3333-4333-8333-333333333333'
  const bootB = '44444444-4444-4444-8444-444444444444'
  const emitted = []
  const timers = { setTimeout() { return { unref() {} } }, clearTimeout() {} }
  const createRuntime = (bootId) => createMlcAgentRuntime({
    configuration: Object.freeze({ formatVersion: 1, enabled: true, rebootEnabled: false, central: Object.freeze({ baseUrl: 'https://mlc-central.invalid' }), device: null }),
    bootstrapExists: () => false,
    bootIdentity: { read: async () => bootId },
    createLoop: () => ({ async runOnce() {} }),
    createTelemetry: () => ({ async publish() {}, async publishEvents(input) { emitted.push(input); return { accepted: true } } }),
    now: () => new Date('2030-01-15T12:00:00.000Z'),
    timers,
    logger: { info() {} },
  })

  const runtime = createRuntime(bootA)
  await runtime.start()
  await runtime.stop()
  await runtime.start()
  await runtime.stop()
  assert.equal(emitted.length, 1, 'un stop/start avec le même boot ne doit pas réémettre l événement')

  const changedBootRuntime = createRuntime(bootB)
  await changedBootRuntime.start()
  assert.equal(emitted.length, 2, 'un bootId différent doit autoriser un nouvel événement')
  assert.notEqual(emitted[0].events[0].eventId, emitted[1].events[0].eventId)

  const restartedServiceRuntime = createRuntime(bootA)
  await restartedServiceRuntime.start()
  assert.equal(emitted.length, 3, 'un nouveau runtime retente best-effort l événement du boot courant')
  assert.equal(emitted[2].events[0].eventId, emitted[0].events[0].eventId,
    'un redémarrage du service doit conserver l eventId déterministe du boot')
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

test('le client d’événements garantit 50 éléments maximum et 2 KiB par payload avant toute requête', async () => {
  let requests = 0
  const client = createServerComTelemetryClient({
    loadIdentity: () => ({
      privateKeyPem: '-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n',
      clientCertificatePem: '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n',
      caCertificatePem: '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n',
    }),
    request() { requests += 1; throw new Error('request must not run') },
  })
  const baseEvent = (suffix) => ({
    eventId: `22222222-2222-4222-8222-${String(suffix).padStart(12, '0')}`,
    type: 'realtime_variables', occurredAt: '2030-01-15T12:00:00.000Z',
    payload: { formatVersion: 1, collectedAt: '2030-01-15T12:00:00.000Z', variables: { systemBootedAt: '2030-01-15T10:00:00.000Z' } },
  })

  await assert.rejects(client.publishEvents({
    configuration: { central: { baseUrl: 'https://mlc-central.invalid' } },
    events: Array.from({ length: 51 }, (_, index) => baseEvent(index)),
  }), { code: 'MLC_AGENT_TELEMETRY_UNAVAILABLE' })
  await assert.rejects(client.publishEvents({
    configuration: { central: { baseUrl: 'https://mlc-central.invalid' } },
    events: [{ ...baseEvent(1), payload: { first: 'x'.repeat(1024), second: 'x'.repeat(1024) } }],
  }), { code: 'MLC_AGENT_TELEMETRY_UNAVAILABLE' })
  assert.equal(requests, 0)
})
