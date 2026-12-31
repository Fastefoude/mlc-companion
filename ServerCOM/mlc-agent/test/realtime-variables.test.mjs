import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRealtimeVariablesPuller, projectRealtimeVariables, realtimeVariablesEventId } from '../src/realtime-variables.mjs'
import { createMlcAgentRuntime } from '../src/runtime.mjs'

const snapshot = Object.freeze({ formatVersion: 1, collectedAt: '2030-01-15T12:00:00.000Z', variables: Object.freeze({ systemBootedAt: '2030-01-15T10:00:00.000Z', 'companion.version': '5.1.0', token: 'never' }) })

test('la projection I4 est fixe, expurgée et sous 2 KiB', () => {
  assert.deepEqual(projectRealtimeVariables(snapshot), { formatVersion: 1, collectedAt: '2030-01-15T12:00:00.000Z', variables: { systemBootedAt: '2030-01-15T10:00:00.000Z', 'companion.version': '5.1.0' } })
  assert.throws(() => projectRealtimeVariables({ ...snapshot, variables: { systemBootedAt: 'bad' } }), { code: 'MLC_AGENT_REALTIME_VARIABLES_UNAVAILABLE' })
})

test('eventId I4 est v5 déterministe par device boot et collectedAt', () => {
  const a = realtimeVariablesEventId('device-a', '33333333-3333-4333-8333-333333333333', snapshot.collectedAt)
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(a, realtimeVariablesEventId('device-a', '33333333-3333-4333-8333-333333333333', snapshot.collectedAt))
  assert.notEqual(a, realtimeVariablesEventId('device-a', '33333333-3333-4333-8333-333333333333', '2030-01-15T12:00:01.000Z'))
})

test('le puller I4 emploie uniquement la requête loopback fixe et un double sans socket', async () => {
  const captured = []
  const response = new EventEmitter()
  response.statusCode = 200
  response.headers = { 'content-type': 'application/json; charset=utf-8' }
  const { createRealtimeVariablesPuller } = await import('../src/realtime-variables.mjs')
  const puller = createRealtimeVariablesPuller({
    readFile: () => 'a'.repeat(64),
    request(options, onResponse) {
      captured.push(options)
      return Object.assign(new EventEmitter(), {
        end() {
          queueMicrotask(() => {
            onResponse(response)
            response.emit('data', Buffer.from(JSON.stringify(snapshot)))
            response.emit('end')
          })
        },
        destroy() {},
      })
    },
  })

  assert.deepEqual(await puller.pull(), projectRealtimeVariables(snapshot))
  assert.deepEqual(captured, [{
    protocol: 'http:', hostname: '127.0.0.1', port: 3000, method: 'GET',
    path: '/api/telemetry/v1/realtime-variables',
    headers: { accept: 'application/json', authorization: `Bearer ${'a'.repeat(64)}` },
  }])
})

test('le timer poursuit, expurge les erreurs et rejoue exactement le même événement non accusé', async () => {
  const scheduled = []
  const logs = []
  const published = []
  let pulls = 0
  let realtimeAttempts = 0
  const timers = {
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false }
      scheduled.push(timer)
      return timer
    },
    clearTimeout(timer) { timer.cleared = true },
  }
  const runtime = createMlcAgentRuntime({
    configuration: Object.freeze({ formatVersion: 1, enabled: true, rebootEnabled: false, central: Object.freeze({ baseUrl: 'https://mlc-central.invalid' }), device: Object.freeze({ publicId: 'device-a' }) }),
    bootstrapExists: () => false,
    deviceIdentity: { read() { return '44444444-4444-4444-8444-444444444444' } },
    bootIdentity: { async read() { return '33333333-3333-4333-8333-333333333333' } },
    createLoop: () => ({ async runOnce() {} }),
    createRealtimePuller: () => ({
      async pull() {
        pulls += 1
        if (pulls === 1) {
          const error = new Error('SECRET_SENTINEL')
          error.category = 'SECRET_SENTINEL'
          throw error
        }
        return projectRealtimeVariables(snapshot)
      },
    }),
    createTelemetry: () => ({
      async publish() {},
      async publishEvents({ events }) {
        if (events[0].type !== 'realtime_variables') return { accepted: true }
        published.push(events[0])
        realtimeAttempts += 1
        if (realtimeAttempts === 1) throw new Error('transient')
        return { accepted: true }
      },
    }),
    timers,
    logger: { info(event) { logs.push(event) } },
  })

  await runtime.start()
  await scheduled[0].callback()
  await scheduled[1].callback()
  await scheduled[2].callback()
  await runtime.stop()

  assert.equal(pulls, 2, 'le retry de publication ne doit pas re-pull le snapshot non accusé')
  assert.equal(published.length, 2)
  assert.equal(published[0].eventId, published[1].eventId)
  assert.deepEqual(published.map((event) => event.payload), [projectRealtimeVariables(snapshot), projectRealtimeVariables(snapshot)])
  const failures = logs.filter((event) => event.event === 'mlc_agent.realtime_variables_pull_failed')
  assert.deepEqual(failures, [
    { event: 'mlc_agent.realtime_variables_pull_failed', category: 'unavailable' },
    { event: 'mlc_agent.realtime_variables_pull_failed', category: 'unavailable', stage: 'publication', code: 'publication' },
  ])
  assert.doesNotMatch(JSON.stringify(logs), /SECRET_SENTINEL|token|authorization|payload/i)
})

test('le runtime force la collecte quotidienne corrélée avant publication', async () => {
  const scheduled = []
  const published = []
  const refresh = Object.freeze({ requestId: '33333333-3333-4333-8333-333333333333', deviceId: '44444444-4444-4444-8444-444444444444', expiresAt: '2030-01-15T12:00:00.000Z' })
  const runtime = createMlcAgentRuntime({
    configuration: Object.freeze({ formatVersion: 1, enabled: true, rebootEnabled: false, central: Object.freeze({ baseUrl: 'https://mlc-central.invalid' }), device: Object.freeze({ publicId: refresh.deviceId }) }),
    bootstrapExists: () => false, deviceIdentity: { read() { return refresh.deviceId } }, bootIdentity: { async read() { return '55555555-5555-4555-8555-555555555555' } },
    createLoop: () => ({ async runOnce() { return { action: 'refresh-daily-variables', operationId: '22222222-2222-4222-8222-222222222222', refresh } } }),
    createRealtimePuller: () => ({ async pull({ collection }) { return { ...projectRealtimeVariables(snapshot), collection } } }),
    createTelemetry: () => ({ async publish() {}, async publishEvents({ events }) { published.push(events[0]); return { accepted: true } } }),
    timers: { setTimeout(callback) { const timer = { callback }; scheduled.push(timer); return timer }, clearTimeout() {} }, logger: { info() {} }, now: () => new Date('2030-01-15T11:55:00.000Z'),
  })
  await runtime.start(); await scheduled[0].callback(); await runtime.stop()
  const proof = published.find((event) => event.type === 'realtime_variables')
  assert.deepEqual(proof.payload.collection, { kind: 'daily-refresh', requestId: refresh.requestId, deviceId: refresh.deviceId, completedAt: '2030-01-15T11:55:00.000Z' })
})

test('l instrumentation HTTP expurgée distingue les échecs de pull sans journaliser les données de doubles', async () => {
  const secretBody = 'BODY_SECRET_SENTINEL'
  const secretHeader = 'HEADER_SECRET_SENTINEL'
  const cases = [
    { name: '200 JSON', response: { statusCode: 200, headers: { 'content-type': 'application/json', authorization: secretHeader }, body: JSON.stringify(snapshot) }, expected: null },
    { name: '200 non JSON', response: { statusCode: 200, headers: { 'content-type': 'text/html', authorization: secretHeader }, body: secretBody }, expected: { stage: 'pull', code: 'content_type', contentTypeJson: false } },
    ...[401, 403, 404, 500].map((statusCode) => ({ name: String(statusCode), response: { statusCode, headers: { 'content-type': 'application/json', authorization: secretHeader }, body: secretBody }, expected: { stage: 'pull', code: 'http_status', httpStatus: statusCode } })),
    { name: 'absence réponse', response: null, expected: { stage: 'pull', code: 'no_response' } },
  ]
  for (const scenario of cases) {
    const logs = []
    const response = scenario.response && Object.assign(new EventEmitter(), scenario.response)
    const puller = createRealtimeVariablesPuller({
      readFile: () => 'a'.repeat(64),
      request(_options, onResponse) {
        return Object.assign(new EventEmitter(), {
          end() { queueMicrotask(() => { onResponse(response); if (response) { response.emit('data', Buffer.from(response.body)); response.emit('end') } }) },
          destroy() {},
        })
      },
    })
    const runtime = createTestRuntime({ puller, logger: { info(event) { logs.push(event) } } })
    await runOneRealtimeCycle(runtime)
    const failures = logs.filter((event) => event.event === 'mlc_agent.realtime_variables_pull_failed')
    if (scenario.expected === null) assert.deepEqual(failures, [])
    else assert.deepEqual(failures, [{ event: 'mlc_agent.realtime_variables_pull_failed', category: 'http_status', ...scenario.expected }])
    const serialized = JSON.stringify(failures)
    assert.doesNotMatch(serialized, new RegExp(`${secretBody}|${secretHeader}`))
  }
})

test('l instrumentation expurgée distingue transport, timeout et publication sans propager les champs inattendus', async () => {
  const secret = 'PUBLISH_SECRET_SENTINEL'
  const scenarios = [
    { name: 'transport', puller: () => ({ async pull() { const error = new Error(secret); error.category = 'transport'; error.headers = { authorization: secret }; throw error } }), expected: { stage: 'pull', code: 'transport' } },
    { name: 'timeout', puller: () => ({ async pull() { const error = new Error(secret); error.category = 'timeout'; error.url = secret; throw error } }), expected: { stage: 'pull', code: 'timeout' } },
    { name: 'publication', puller: () => ({ async pull() { return projectRealtimeVariables(snapshot) } }), publishEvents: async () => { const error = new Error(secret); error.token = secret; throw error }, expected: { stage: 'publication', code: 'publication' } },
  ]
  for (const scenario of scenarios) {
    const logs = []
    const runtime = createTestRuntime({ puller: scenario.puller(), publishEvents: scenario.publishEvents, logger: { info(event) { logs.push(event) } } })
    await runOneRealtimeCycle(runtime)
    const failures = logs.filter((event) => event.event === 'mlc_agent.realtime_variables_pull_failed')
    assert.deepEqual(failures, [{ event: 'mlc_agent.realtime_variables_pull_failed', category: scenario.name === 'publication' ? 'unavailable' : scenario.name, ...scenario.expected }])
    assert.doesNotMatch(JSON.stringify(logs), new RegExp(secret))
  }
})

function createTestRuntime({ puller, publishEvents = async () => ({ accepted: true }), logger }) {
  const scheduled = []
  const timers = { setTimeout(callback) { const timer = { callback }; scheduled.push(timer); return timer }, clearTimeout() {} }
  const runtime = createMlcAgentRuntime({
    configuration: Object.freeze({ formatVersion: 1, enabled: true, rebootEnabled: false, central: Object.freeze({ baseUrl: 'https://central.invalid' }), device: Object.freeze({ publicId: 'device-a' }) }),
    bootstrapExists: () => false,
    deviceIdentity: { read() { return '44444444-4444-4444-8444-444444444444' } },
    bootIdentity: { async read() { return '33333333-3333-4333-8333-333333333333' } },
    createLoop: () => ({ async runOnce() {} }),
    createRealtimePuller: () => puller,
    createTelemetry: () => ({ async publish() {}, publishEvents }),
    timers,
    logger,
  })
  return { runtime, scheduled }
}

async function runOneRealtimeCycle({ runtime, scheduled }) {
  await runtime.start()
  await scheduled[0].callback()
  await runtime.stop()
}
