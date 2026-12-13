import test from 'node:test'
import assert from 'node:assert/strict'
import { createInfluxEventsRelay } from '../src/influx-events-relay.mjs'

test('le relais désactivé ne contacte pas InfluxDB et expose un état neutre', async () => {
  let calls = 0
  const relay = createInfluxEventsRelay({
    config: null,
    fetch: async () => { calls += 1 },
  })

  const result = await relay.relay({
    deviceId: 'device-1',
    eventId: 'event-1',
    type: 'loop_failed',
    occurredAt: '2026-12-12T14:00:00.000Z',
    payload: {},
    receivedAt: '2026-12-12T14:00:00.000Z',
  })

  assert.deepEqual(result, { relayed: false, reason: 'disabled' })
  assert.equal(calls, 0)
  assert.deepEqual(relay.metrics(), { failures: 0, queued: 0, oldestQueuedAgeMilliseconds: null })
})

test('le relais refuse une URL InfluxDB externe avant tout appel fetch', () => {
  let calls = 0

  assert.throws(
    () => createInfluxEventsRelay({
      config: {
        url: 'https://outside.example',
        org: 'mlc',
        bucket: 'mlc_agent_events',
        token: 'token-sentinel',
      },
      fetch: async () => { calls += 1 },
    }),
    /URL InfluxDB doit viser le relais local/,
  )

  assert.equal(calls, 0)
})

test('le relais accepte le loopback IPv6 encadré et refuse les URL externes avant tout appel fetch', () => {
  let calls = 0

  assert.doesNotThrow(() => createInfluxEventsRelay({
    config: {
      url: 'http://[::1]:8086',
      org: 'mlc',
      bucket: 'mlc_agent_events',
      token: 'token-sentinel',
    },
    fetch: async () => { calls += 1 },
  }))

  for (const url of [
    'http://[::ffff:127.0.0.1]:8086',
    'http://[::ffff:7f00:1]:8086',
    'http://::1:8086',
    'https://outside.example',
  ]) {
    assert.throws(
      () => createInfluxEventsRelay({
        config: { url, org: 'mlc', bucket: 'mlc_agent_events', token: 'token-sentinel' },
        fetch: async () => { calls += 1 },
      }),
      /URL InfluxDB/,
      url,
    )
  }

  assert.equal(calls, 0)
})

test('le relais écrit un événement expurgé avec une clé de point InfluxDB stable', async () => {
  const calls = []
  const relay = createInfluxEventsRelay({
    config: {
      url: 'http://influxdb:8086',
      org: 'mlc',
      bucket: 'mlc_agent_events',
      token: 'test-token',
    },
    now: () => new Date('2026-12-12T14:05:00.000Z'),
    fetch: async (url, options) => {
      calls.push({ url, options })
      return { ok: true, status: 204 }
    },
  })

  const result = await relay.relay({
    deviceId: 'device-1',
    eventId: 'event-1',
    type: 'enrollment_failed',
    occurredAt: '2026-12-12T14:00:00.000Z',
    payload: { category: 'controlled_category', httpStatus: 400 },
    receivedAt: '2026-12-12T14:00:00.000Z',
  })

  assert.deepEqual(result, { relayed: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://influxdb:8086/api/v2/write?org=mlc&bucket=mlc_agent_events&precision=ns')
  assert.equal(calls[0].options.headers.Authorization, 'Token test-token')
  assert.match(calls[0].options.body, /^agent_event,device_id=device-1,event_id=event-1,event_type=enrollment_failed /)
  assert.match(calls[0].options.body, /central_received_at="2026-12-12T14:00:00\.000Z"/)
  assert.match(calls[0].options.body, /1797084000000000000$/)
})

test('le relais échoué ne consigne ni jeton ni payload dans sa télémétrie', async () => {
  const observations = []
  const relay = createInfluxEventsRelay({
    config: {
      url: 'http://influxdb:8086',
      org: 'mlc',
      bucket: 'mlc_agent_events',
      token: 'token-sentinel',
    },
    report: (observation) => observations.push(observation),
    fetch: async () => ({ ok: false, status: 503 }),
  })

  await assert.rejects(
    relay.relay({
      deviceId: 'device-1',
      eventId: 'event-1',
      type: 'loop_failed',
      occurredAt: '2026-12-12T14:00:00.000Z',
      payload: { forbidden: 'payload-sentinel' },
      receivedAt: '2026-12-12T14:00:00.000Z',
    }),
    /InfluxDB a refusé l écriture/,
  )

  assert.deepEqual(observations, [{ kind: 'influx_events_write_failed', status: 503 }])
  assert.equal(JSON.stringify(observations).includes('token-sentinel'), false)
  assert.equal(JSON.stringify(observations).includes('payload-sentinel'), false)
  assert.deepEqual(relay.metrics(), { failures: 1, queued: 0, oldestQueuedAgeMilliseconds: null })
})

test('le relais réécrit le même point Influx pour une reprise du même événement', async () => {
  const bodies = []
  let clock = 0
  const relay = createInfluxEventsRelay({
    config: { url: 'http://influxdb:8086', org: 'mlc', bucket: 'mlc_agent_events', token: 'test-token' },
    now: () => new Date(`2026-12-12T14:0${clock += 1}:00.000Z`),
    fetch: async (_url, options) => {
      bodies.push(options.body)
      return { ok: true, status: 204 }
    },
  })
  const event = {
    deviceId: 'device-1', eventId: 'event-1', type: 'loop_failed', occurredAt: '2026-12-12T14:00:00.000Z', payload: { category: 'controlled_category' },
    receivedAt: '2026-12-12T14:00:00.000Z',
  }

  await relay.relay(event)
  await relay.relay(event)

  assert.equal(bodies.length, 2)
  assert.match(bodies[0], /event_id=event-1/)
  assert.equal(bodies[1], bodies[0])
})
