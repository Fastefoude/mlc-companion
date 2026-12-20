import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createAgentEventRepository } from '../src/agent-event-repository.mjs'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_A = '11111111-1111-4111-8111-111111111111'
const DEVICE_B = '22222222-2222-4222-8222-222222222222'

function payload(collectedAt, toolVariables, collection = undefined) {
  return {
    formatVersion: 2,
    collectedAt,
    variables: { systemBootedAt: '2030-01-01T00:00:00.000Z' },
    toolVariables,
    ...(collection === undefined ? {} : { collection }),
  }
}

function variable(key, type, state, readAt, valueOrError) {
  if (state === 'available') return { key, type, state, readAt, value: valueOrError }
  if (state === 'error') return { key, type, state, readAt, error: valueOrError }
  return { key, type, state, readAt }
}

function repositoryFor(rows) {
  const client = {
    async connect() {},
    async end() {},
    async query(sql, values) {
      const deviceRows = rows.filter((row) => row.device_id === values[0])
      if (/ORDER BY received_at DESC LIMIT 1/.test(sql)) return { rows: deviceRows.slice(-1) }
      assert.match(sql, /SELECT payload, occurred_at, received_at FROM agent_events/)
      return { rows: deviceRows }
    },
  }
  return createAgentEventRepository({ databaseUrl: 'postgresql://fixture', createClient: () => client })
}

async function invoke(server, url) {
  const request = Readable.from([])
  request.method = 'GET'
  request.url = url
  request.headers = { cookie: 'mlc_operator_session=fixture' }
  const result = { statusCode: null, body: '' }
  await new Promise((resolve) => {
    const response = { writeHead(statusCode) { result.statusCode = statusCode }, end(chunk = '') { result.body += chunk; resolve() } }
    server.emit('request', request, response)
  })
  return { ...result, json: JSON.parse(result.body) }
}

test('le moniteur compose les projections partielles par appareil et clé sans réinitialiser valeur, date ou état', async () => {
  const rows = [
    { device_id: DEVICE_A, occurred_at: '2030-01-01T00:01:00.000Z', received_at: '2030-01-01T00:01:01.000Z', payload: payload('2030-01-01T00:01:00.000Z', [variable('studio.daily', 'number', 'available', '2030-01-01T00:01:00.000Z', 1)]) },
    { device_id: DEVICE_A, occurred_at: '2030-01-01T00:02:00.000Z', received_at: '2030-01-01T00:02:01.000Z', payload: payload('2030-01-01T00:02:00.000Z', [variable('studio.change', 'boolean', 'available', '2030-01-01T00:02:00.000Z', true)]) },
    { device_id: DEVICE_B, occurred_at: '2030-01-01T00:03:00.000Z', received_at: '2030-01-01T00:03:01.000Z', payload: payload('2030-01-01T00:03:00.000Z', [variable('studio.daily', 'number', 'available', '2030-01-01T00:03:00.000Z', 9)]) },
    { device_id: DEVICE_A, occurred_at: '2030-01-01T00:04:00.000Z', received_at: '2030-01-01T00:04:01.000Z', payload: payload('2030-01-01T00:04:00.000Z', [variable('studio.change', 'boolean', 'pending', '2030-01-01T00:04:00.000Z')]) },
    { device_id: DEVICE_A, occurred_at: '2030-01-01T00:05:00.000Z', received_at: '2030-01-01T00:05:01.000Z', payload: payload('2030-01-01T00:05:00.000Z', [variable('studio.daily', 'number', 'available', '2030-01-01T00:05:00.000Z', 2)], { kind: 'daily-refresh', requestId: '33333333-3333-4333-8333-333333333333', deviceId: DEVICE_A, completedAt: '2030-01-01T00:05:00.000Z' }) },
  ]
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, role: 'administrator', login: 'admin' }) },
    agentEventRepository: repositoryFor(rows),
  })

  const afterRefresh = await invoke(server, `/api/admin/devices/${DEVICE_A}/realtime-variables`)
  assert.equal(afterRefresh.statusCode, 200)
  assert.deepEqual(afterRefresh.json, {
    deviceId: DEVICE_A,
    receivedAt: '2030-01-01T00:05:01.000Z',
    toolVariables: [
      variable('studio.change', 'boolean', 'pending', '2030-01-01T00:04:00.000Z'),
      variable('studio.daily', 'number', 'available', '2030-01-01T00:05:00.000Z', 2),
    ],
  })

  rows.push({ device_id: DEVICE_A, occurred_at: '2030-01-01T00:03:30.000Z', received_at: '2030-01-01T00:06:00.000Z', payload: payload('2030-01-01T00:03:30.000Z', [variable('studio.change', 'boolean', 'available', '2030-01-01T00:03:30.000Z', false)]) })
  const afterDelayedEvent = await invoke(server, `/api/admin/devices/${DEVICE_A}/realtime-variables`)
  assert.deepEqual(afterDelayedEvent.json, afterRefresh.json)

  rows.push({ device_id: DEVICE_A, occurred_at: '2030-01-01T00:06:00.000Z', received_at: '2030-01-01T00:06:01.000Z', payload: payload('2030-01-01T00:06:00.000Z', [variable('studio.change', 'boolean', 'available', '2030-01-01T00:06:00.000Z', false)]) })
  const afterRecovery = await invoke(server, `/api/admin/devices/${DEVICE_A}/realtime-variables`)
  assert.deepEqual(afterRecovery.json, {
    deviceId: DEVICE_A,
    receivedAt: '2030-01-01T00:06:01.000Z',
    toolVariables: [
      variable('studio.change', 'boolean', 'available', '2030-01-01T00:06:00.000Z', false),
      variable('studio.daily', 'number', 'available', '2030-01-01T00:05:00.000Z', 2),
    ],
  })

  const otherDevice = await invoke(server, `/api/admin/devices/${DEVICE_B}/realtime-variables`)
  assert.deepEqual(otherDevice.json.toolVariables, [variable('studio.daily', 'number', 'available', '2030-01-01T00:03:00.000Z', 9)])
})
