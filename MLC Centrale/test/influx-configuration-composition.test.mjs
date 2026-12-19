import test from 'node:test'
import assert from 'node:assert/strict'
import { createApplication } from '../src/application.mjs'
import { createInfluxEventsRelay } from '../src/influx-events-relay.mjs'
import { createInfluxEventsReader } from '../src/influx-events-reader.mjs'

const baseEnvironment = Object.freeze({
  MLC_DATABASE_URL: 'postgresql://mlc_central_login@postgres:5432/mlc_central',
  MLC_DEPLOYMENT_TARGET: 'docker-debian',
  MLC_OPERATOR_CREDENTIALS_FILE: '/fixture/operator.json',
  MLC_ARTIFACT_STORAGE_ROOT: '/fixture/artifacts',
})

function compose({ environment, createReader = createInfluxEventsReader }) {
  let serverOptions
  const application = createApplication({
    environment,
    readFile(path) {
      assert.equal(path, '/fixture/influx-token')
      return 'fixture-token\n'
    },
    createDatabase() { return { ping: async () => true } },
    createInfluxEventsRelay,
    createInfluxEventsReader: createReader,
    createHealthServer(options) {
      serverOptions = options
      return { listen() {}, close() {} }
    },
  })
  return { application, serverOptions }
}

test('createApplication compose le relais et le lecteur Influx activés depuis la configuration', () => {
  const { application, serverOptions } = compose({
    environment: {
      ...baseEnvironment,
      MLC_INFLUX_EVENTS_ENABLED: 'true',
      MLC_INFLUX_EVENTS_URL: 'http://influxdb:8086',
      MLC_INFLUX_EVENTS_ORG: 'mlc',
      MLC_INFLUX_EVENTS_TOKEN_FILE: '/fixture/influx-token',
    },
  })

  assert.equal(application.config.influxEvents.url, 'http://influxdb:8086')
  assert.equal(typeof application.influxEventsRelay.relay, 'function')
  assert.equal(application.influxEventsReader.enabled, true)
  assert.equal(serverOptions.influxEventsRelay, application.influxEventsRelay)
  assert.equal(serverOptions.influxEventsReader, application.influxEventsReader)
})

test('createApplication compose le relais et le lecteur désactivés sans fichier Influx', async () => {
  const { application, serverOptions } = compose({ environment: baseEnvironment })

  assert.equal(application.config.influxEvents, null)
  assert.deepEqual(await application.influxEventsRelay.relay(), { relayed: false, reason: 'disabled' })
  assert.equal(application.influxEventsReader.enabled, false)
  assert.deepEqual(await application.influxEventsReader.list(), { items: [], hasMore: false })
  assert.equal(serverOptions.influxEventsRelay, application.influxEventsRelay)
  assert.equal(serverOptions.influxEventsReader, application.influxEventsReader)
})

test('createApplication conserve le lecteur composé lorsque le double Influx est indisponible', async () => {
  let fetchCalls = 0
  const { application, serverOptions } = compose({
    environment: {
      ...baseEnvironment,
      MLC_INFLUX_EVENTS_ENABLED: 'true',
      MLC_INFLUX_EVENTS_URL: 'http://influxdb:8086',
      MLC_INFLUX_EVENTS_ORG: 'mlc',
      MLC_INFLUX_EVENTS_TOKEN_FILE: '/fixture/influx-token',
    },
    createReader({ config }) {
      return createInfluxEventsReader({
        config,
        async fetch() {
          fetchCalls += 1
          return { ok: false, text: async () => '' }
        },
      })
    },
  })

  await assert.rejects(
    application.influxEventsReader.list({ deviceId: 'device-1', from: '2026-01-01T00:00:00.000Z', limit: 1, offset: 0 }),
    /InfluxDB est indisponible/,
  )
  assert.equal(fetchCalls, 1)
  assert.equal(serverOptions.influxEventsReader, application.influxEventsReader)
})
