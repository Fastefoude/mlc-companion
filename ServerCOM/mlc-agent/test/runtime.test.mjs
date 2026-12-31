import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createMlcAgentRuntime } from '../src/runtime.mjs'

test('createMlcAgentRuntime accepte la configuration déjà chargée sans relire le fichier', async () => {
  let reads = 0
  const runtime = createMlcAgentRuntime({
    configuration: Object.freeze({
      formatVersion: 1,
      enabled: false,
      central: Object.freeze({ baseUrl: 'https://mlc-central.invalid' }),
      device: null,
    }),
    loadConfiguration() {
      reads += 1
      throw new Error('le fichier ne doit pas être relu')
    },
    logger: { info() {} },
  })

  assert.deepEqual(await runtime.start(), {
    state: 'disabled',
    configuration: {
      enabled: false,
      central: { baseUrl: 'https://mlc-central.invalid' },
      device: null,
    },
  })
  assert.equal(reads, 0, 'la configuration injectée doit être utilisée telle quelle')
})

test('createMlcAgentRuntime compose la frontière reboot dédiée désactivée dans la boucle', async () => {
  const captured = []
  const timers = { setTimeout() { return { unref() {} } }, clearTimeout() {} }
  const privilegedClient = { async requestReboot() { throw new Error('non appelé') } }
  const runtime = createMlcAgentRuntime({
    configuration: { formatVersion: 1, enabled: true, rebootEnabled: false, central: { baseUrl: 'https://mlc-central.invalid' }, device: null },
    bootstrapExists: () => false,
    createRebootPrerequisites() { throw new Error('les prérequis ne doivent pas être composés quand reboot est désactivé') },
    createRebootExecutor() { throw new Error('l exécuteur ne doit pas être composé quand reboot est désactivé') },
    createRebootPrivilegedClient(options) { captured.push(['port', options]); return privilegedClient },
    createLoop(options) { captured.push(['loop', options]); return { async runOnce() {} } },
    createTelemetry: () => ({ async publish() {} }),
    timers,
    logger: { info() {} },
  })
  await runtime.start()
  assert.equal(captured[0][0], 'port')
  assert.deepEqual(captured[0][1], { enabled: false, runtimePrerequisites: null, run: null })
  assert.equal(captured[1][0], 'loop')
  assert.equal(captured[1][1].privilegedClient, privilegedClient)
})

test('createMlcAgentRuntime ouvre la frontière reboot seulement si rebootEnabled vaut true', async () => {
  const captured = []
  const timers = { setTimeout() { return { unref() {} } }, clearTimeout() {} }
  const prerequisites = Object.freeze({ clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true })
  const executor = Object.freeze({ async run() { return { status: 'accepted' } } })
  const privilegedClient = { async requestReboot() { throw new Error('non appelé') } }
  const runtime = createMlcAgentRuntime({
    configuration: { formatVersion: 1, enabled: true, rebootEnabled: true, central: { baseUrl: 'https://mlc-central.invalid' }, device: null },
    bootstrapExists: () => false,
    deviceIdentity: { read: () => '33333333-3333-4333-8333-333333333333' },
    createRebootPrerequisites(options) { captured.push(['prerequisites', options]); return prerequisites },
    createRebootExecutor(options) { captured.push(['executor', options]); return executor },
    createRebootPrivilegedClient(options) { captured.push(['port', options]); return privilegedClient },
    createLoop(options) { captured.push(['loop', options]); return { async runOnce() {} } },
    createTelemetry: () => ({ async publish() {} }),
    timers,
    logger: { info() {} },
  })

  await runtime.start()

  assert.deepEqual(captured.map(([kind]) => kind), ['prerequisites', 'executor', 'port', 'loop'])
  // Le port reçoit la FONCTION run de l'exécuteur, pas l'objet { run } :
  // la garde du client rejette tout non-fonction (bug terrain 2026-12-09).
  assert.deepEqual(captured[2][1], { enabled: true, runtimePrerequisites: prerequisites, run: executor.run })
  assert.equal(captured[3][1].privilegedClient, privilegedClient)
  // L'identité locale de l'agent accompagne la boucle : c'est elle qui lie la
  // cible de toute intention reboot.
  assert.equal(captured[3][1].localDeviceId, '33333333-3333-4333-8333-333333333333')
})

test('createMlcAgentRuntime reste fermé sur reboot si l identité locale est indisponible', async () => {
  const captured = []
  const timers = { setTimeout() { return { unref() {} } }, clearTimeout() {} }
  const events = []
  const runtime = createMlcAgentRuntime({
    configuration: { formatVersion: 1, enabled: true, rebootEnabled: true, central: { baseUrl: 'https://mlc-central.invalid' }, device: null },
    bootstrapExists: () => false,
    deviceIdentity: { read: () => { throw Object.assign(new Error('identité absente'), { code: 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE' }) } },
    createRebootPrerequisites: () => Object.freeze({ clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true }),
    createRebootExecutor: () => Object.freeze({ async run() { return { status: 'accepted' } } }),
    createRebootPrivilegedClient: (options) => ({ async requestReboot() {} }),
    createLoop(options) { captured.push(options); return { async runOnce() {} } },
    createTelemetry: () => ({ async publish() {} }),
    timers,
    logger: { info(event) { events.push(event) } },
  })

  await runtime.start()

  assert.equal(captured[0].localDeviceId, null)
  assert.equal(events.some((event) => event.event === 'mlc_agent.reboot_identity_unavailable'), true)
})

test('createMlcAgentRuntime démarre puis arrête proprement sans créer de client réseau', async () => {
  let reads = 0
  const events = []
  const runtime = createMlcAgentRuntime({
    loadConfiguration() {
      reads += 1
      return Object.freeze({
        formatVersion: 1,
        enabled: true,
        central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
        device: Object.freeze({ publicId: 'mlc-device-001' }),
      })
    },
    logger: {
      info(event) {
        events.push(event)
      },
    },
  })

  assert.deepEqual(runtime.snapshot(), { state: 'stopped' })
  assert.deepEqual(await runtime.start(), {
    state: 'idle',
    configuration: {
      enabled: true,
      central: { baseUrl: 'https://mlc-central.example.invalid' },
      device: { publicId: 'mlc-device-001' },
    },
  })
  assert.equal(reads, 1)
  assert.deepEqual(events, [{ event: 'mlc_agent.started', enabled: true }])

  assert.deepEqual(await runtime.stop(), { state: 'stopped' })
  assert.deepEqual(events, [
    { event: 'mlc_agent.started', enabled: true },
    { event: 'mlc_agent.stopped' },
  ])
})

test('createMlcAgentRuntime enrôle une seule fois au démarrage si le bootstrap est présent', async () => {
  const calls = []
  const scheduled = []
  const timers = {
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false }
      scheduled.push(timer)
      return timer
    },
    clearTimeout(timer) {
      timer.cleared = true
    },
  }
  const runtime = createMlcAgentRuntime({
    loadConfiguration: () => Object.freeze({
      formatVersion: 1,
      enabled: true,
      central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
      device: Object.freeze({ publicId: 'mlc-device-001' }),
    }),
    bootstrapExists: () => true,
    enrollmentClient: {
      async enroll() {
        calls.push('enroll')
        return Object.freeze({ identityDirectory: '/var/lib/mlc-agent/identity' })
      },
    },
    createLoop: () => ({
      async runOnce() {
        calls.push('runOnce')
      },
    }),
    createTelemetry: () => ({
      async publish() {
        calls.push('publishTelemetry')
      },
    }),
    timers,
    intervalMs: 100,
    logger: { info(event) { calls.push(event.event) } },
  })

  assert.deepEqual(await runtime.start(), {
    state: 'idle',
    configuration: {
      enabled: true,
      central: { baseUrl: 'https://mlc-central.example.invalid' },
      device: { publicId: 'mlc-device-001' },
    },
  })
  assert.deepEqual(calls, ['mlc_agent.started', 'enroll', 'mlc_agent.enrollment_succeeded'])
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 0)
  await scheduled[0].callback()
  assert.deepEqual(calls, [
    'mlc_agent.started',
    'enroll',
    'mlc_agent.enrollment_succeeded',
    'runOnce',
    'publishTelemetry',
    'mlc_agent.realtime_variables_pull_failed',
  ])
  assert.equal(scheduled.length, 2)
  assert.equal(scheduled[1].delay, 100)
})

test('createMlcAgentRuntime sérialise boucle et télémétrie, applique le backoff et annule le timer à l arrêt', async () => {
  const calls = []
  const scheduled = []
  const timers = {
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false }
      scheduled.push(timer)
      return timer
    },
    clearTimeout(timer) {
      timer.cleared = true
    },
  }
  let releaseLoop
  const runtime = createMlcAgentRuntime({
    configuration: Object.freeze({
      formatVersion: 1,
      enabled: true,
      central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
      device: Object.freeze({ publicId: 'mlc-device-001' }),
    }),
    bootstrapExists: () => false,
    createLoop: () => ({
      runOnce() {
        calls.push('runOnce')
        return new Promise((resolve) => { releaseLoop = resolve })
      },
    }),
    createTelemetry: () => ({
      async publish() {
        calls.push('publishTelemetry')
        throw new Error('fixture-secret-never-log')
      },
    }),
    timers,
    intervalMs: 100,
    retryDelayMs: 7,
    logger: { info(event) { calls.push(event.event) } },
  })

  await runtime.start()
  assert.equal(scheduled.length, 1)
  const active = scheduled[0].callback()
  await Promise.resolve()
  assert.deepEqual(calls, ['mlc_agent.started', 'runOnce'])
  assert.equal(scheduled.length, 1, 'aucun timer concurrent avant la fin du cycle actif')

  releaseLoop()
  await active
  assert.deepEqual(calls, [
    'mlc_agent.started',
    'runOnce',
    'publishTelemetry',
    'mlc_agent.telemetry_failed',
    'mlc_agent.realtime_variables_pull_failed',
  ])
  assert.equal(scheduled.length, 2)
  assert.equal(scheduled[1].delay, 7)

  await runtime.stop()
  assert.equal(scheduled[1].cleared, true)
})

test('createMlcAgentRuntime expose device null tant que le publicId système est absent', async () => {
  const runtime = createMlcAgentRuntime({
    loadConfiguration: () => Object.freeze({
      formatVersion: 1,
      enabled: true,
      central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
      device: null,
    }),
    logger: { info() {} },
  })

  assert.deepEqual(await runtime.start(), {
    state: 'idle',
    configuration: {
      enabled: true,
      central: { baseUrl: 'https://mlc-central.example.invalid' },
      device: null,
    },
  })
  await runtime.stop()
})

test('createMlcAgentRuntime expurge une erreur de détection bootstrap et revient stopped', async () => {
  const events = []
  const runtime = createMlcAgentRuntime({
    loadConfiguration: () => Object.freeze({
      formatVersion: 1,
      enabled: true,
      central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
      device: Object.freeze({ publicId: 'mlc-device-001' }),
    }),
    bootstrapExists() { throw new Error('fixture-secret-never-log') },
    enrollmentClient: { async enroll() { throw new Error('ne doit pas être appelé') } },
    logger: { info(event) { events.push(event) } },
  })

  await assert.rejects(runtime.start(), { code: 'MLC_AGENT_RUNTIME_UNAVAILABLE' })
  assert.deepEqual(runtime.snapshot(), { state: 'stopped' })
  assert.deepEqual(events, [
    { event: 'mlc_agent.started', enabled: true },
    { event: 'mlc_agent.enrollment_failed', category: 'indeterminate' },
  ])
})

test('createMlcAgentRuntime journalise uniquement la catégorie TLS prédéfinie sans donnée de l erreur', async () => {
  const events = []
  const sensitiveError = new Error('https://central.invalid/?token=fixture-token CSR=fixture-csr')
  sensitiveError.enrollmentFailure = Object.freeze({ category: 'tls' })
  const runtime = createMlcAgentRuntime({
    loadConfiguration: () => Object.freeze({
      formatVersion: 1,
      enabled: true,
      central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
      device: Object.freeze({ publicId: 'mlc-device-001' }),
    }),
    bootstrapExists: () => true,
    enrollmentClient: { async enroll() { throw sensitiveError } },
    logger: { info(event) { events.push(event) } },
  })

  await assert.rejects(runtime.start(), { code: 'MLC_AGENT_RUNTIME_UNAVAILABLE' })
  assert.deepEqual(events.at(-1), { event: 'mlc_agent.enrollment_failed', category: 'tls' })
  assert.doesNotMatch(JSON.stringify(events), /central\.invalid|fixture-token|fixture-csr/i)
})

test('createMlcAgentRuntime ne précise pas une catégorie d enrôlement inconnue', async () => {
  const events = []
  const unknownError = new Error('fixture-secret-never-log')
  unknownError.enrollmentFailure = Object.freeze({ category: 'invented' })
  const runtime = createMlcAgentRuntime({
    loadConfiguration: () => Object.freeze({
      formatVersion: 1,
      enabled: true,
      central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
      device: Object.freeze({ publicId: 'mlc-device-001' }),
    }),
    bootstrapExists: () => true,
    enrollmentClient: { async enroll() { throw unknownError } },
    logger: { info(event) { events.push(event) } },
  })

  await assert.rejects(runtime.start(), { code: 'MLC_AGENT_RUNTIME_UNAVAILABLE' })
  assert.deepEqual(events.at(-1), { event: 'mlc_agent.enrollment_failed', category: 'indeterminate' })
  assert.doesNotMatch(JSON.stringify(events), /fixture-secret-never-log/i)
})

test('createMlcAgentRuntime journalise les catégories de télémétrie fermées sans détail sensible', async () => {
  const categories = [
    ['configuration', undefined],
    ['local_collection', undefined],
    ['identity', undefined],
    ['tls_transport', undefined],
    ['http_response', 503],
    ['indeterminate', undefined],
    ['unknown-category', undefined],
    ['http_response', 99],
  ]

  for (const [category, httpStatus] of categories) {
    const events = []
    const scheduled = []
    const sensitiveError = new Error('https://central.invalid/?token=fixture-token certificate=fixture-cert /sensitive/path')
    sensitiveError.telemetryFailure = Object.freeze({ category, httpStatus })
    const runtime = createMlcAgentRuntime({
      configuration: Object.freeze({
        formatVersion: 1,
        enabled: true,
        central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
        device: Object.freeze({ publicId: 'mlc-device-001' }),
      }),
      createLoop: () => ({ async runOnce() {} }),
      createTelemetry: () => ({ async publish() { throw sensitiveError } }),
      timers: {
        setTimeout(callback) { const timer = { callback }; scheduled.push(timer); return timer },
        clearTimeout() {},
      },
      logger: { info(event) { events.push(event) } },
    })

    await runtime.start()
    await scheduled[0].callback()
    const telemetryEvent = events.find((event) => event.event === 'mlc_agent.telemetry_failed')
    const expectedCategory = ['configuration', 'local_collection', 'identity', 'tls_transport', 'http_response', 'indeterminate'].includes(category)
      ? category
      : 'indeterminate'
    const expected = { event: 'mlc_agent.telemetry_failed', category: expectedCategory }
    if (expectedCategory === 'http_response' && httpStatus >= 100 && httpStatus <= 599) expected.httpStatus = httpStatus
    assert.deepEqual(telemetryEvent, expected)
    assert.doesNotMatch(JSON.stringify(events), /central\.invalid|fixture-token|fixture-cert|sensitive\/path/i)
    await runtime.stop()
  }
})

test('la fabrique télémétrie par défaut transmet le bootId du runtime au client réel', async () => {
  const bootId = '99999999-9999-4999-8999-999999999999'
  const scheduled = []
  const postedBodies = []
  const localTelemetry = {
    formatVersion: 1,
    collectedAt: '2030-01-01T00:00:30.000Z',
    host: 'mlc-pi-01',
    services: { companion: { status: 'running' } },
    health: { status: 'ok' },
    variables: { temperatureCelsius: 41 },
    errors: [],
  }
  const fakeResponse = (statusCode, body = '') => {
    const stream = Readable.from(body === '' ? [] : [Buffer.from(body)])
    stream.statusCode = statusCode
    stream.headers = { 'content-type': 'application/json' }
    return stream
  }
  const runtime = createMlcAgentRuntime({
    configuration: Object.freeze({
      formatVersion: 1,
      enabled: true,
      central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
      device: Object.freeze({ publicId: 'mlc-device-001' }),
    }),
    bootstrapExists: () => false,
    bootIdentity: Object.freeze({ async read() { return bootId } }),
    telemetryClientOptions: Object.freeze({
      loadIdentity: () => Object.freeze({
        privateKeyPem: '-----BEGIN PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----\n',
        clientCertificatePem: '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n',
        caCertificatePem: '-----BEGIN CERTIFICATE-----\nfixture-ca\n-----END CERTIFICATE-----\n',
      }),
      localRequest: (options, onResponse) => ({
        once() {},
        end() { process.nextTick(() => onResponse(fakeResponse(200, JSON.stringify(localTelemetry)))) },
      }),
      request: (options, onResponse) => ({
        once() {},
        write(body) { postedBodies.push(JSON.parse(body)) },
        end() { process.nextTick(() => onResponse(fakeResponse(202))) },
      }),
    }),
    createLoop: () => ({ async runOnce() {} }),
    timers: {
      setTimeout(callback) { const timer = { callback }; scheduled.push(timer); return timer },
      clearTimeout() {},
    },
    logger: { info() {} },
  })

  await runtime.start()
  assert.equal(scheduled.length, 2) // annonce d'adresse, puis boucle de télémétrie
  await scheduled[1].callback()
  await runtime.stop()

  assert.equal(postedBodies.length, 2)
  assert.deepEqual(postedBodies[0], {
    events: [{ eventId: postedBodies[0].events[0].eventId, type: 'reboot_executed', occurredAt: postedBodies[0].events[0].occurredAt, payload: { bootId } }],
  })
  assert.equal(postedBodies[1].variables.bootId, bootId)
  assert.equal(postedBodies[1].variables.temperatureCelsius, 41)
  assert.deepEqual(Object.keys(postedBodies[1]).sort(), [
    'collectedAt', 'errors', 'formatVersion', 'health', 'host', 'services', 'variables',
  ])
})
