import test from 'node:test'
import assert from 'node:assert/strict'
import { createInfluxEventsReader } from '../src/influx-events-reader.mjs'

const filters = Object.freeze({ deviceId: '11111111-1111-4111-8111-111111111111', type: 'loop_failed', from: '2030-01-01T00:00:00.000Z', to: '2030-02-01T00:00:00.000Z', limit: 20, offset: 0 })

test('le lecteur Influx désactivé reste local et ne contacte aucun service', async () => {
  let calls = 0
  const reader = createInfluxEventsReader({ config: null, fetch: async () => { calls += 1 } })
  assert.equal(reader.enabled, false)
  assert.deepEqual(await reader.list(filters), { items: [], hasMore: false })
  assert.equal(calls, 0)
})

test('le lecteur Influx interroge le bucket long terme avec des filtres et ne retourne jamais le payload', async () => {
  const calls = []
  const reader = createInfluxEventsReader({
    config: { url: 'http://influxdb:8086', org: 'mlc', bucket: 'mlc_agent_events', token: 'test-token' },
    fetch: async (url, options) => {
      calls.push({ url, options })
      return { ok: true, text: async () => '#datatype,string,long,dateTime:RFC3339,string,string,string,string\n#group,false,false,false,false,false,false,false\n,result,table,_time,central_received_at,device_id,event_type,event_occurred_at\n,,0,2030-01-15T12:05:00.000Z,2030-01-15T12:05:00.000Z,11111111-1111-4111-8111-111111111111,loop_failed,2030-01-15T12:00:00.000Z\n' }
    },
  })
  const result = await reader.list(filters)
  assert.deepEqual(result, { items: [{ deviceId: filters.deviceId, type: 'loop_failed', occurredAt: '2030-01-15T12:00:00.000Z', receivedAt: '2030-01-15T12:05:00.000Z' }], hasMore: false })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://influxdb:8086/api/v2/query?org=mlc')
  assert.match(calls[0].options.body, /mlc_agent_events/)
  assert.match(calls[0].options.body, /loop_failed/)
  assert.doesNotMatch(JSON.stringify(result), /payload/)
})
