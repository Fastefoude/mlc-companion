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

test('le lecteur Influx expose uniquement les Tool Variables v2 validées, jamais le payload brut', async () => {
  const calls = []
  const reader = createInfluxEventsReader({
    config: { url: 'http://influxdb:8086', org: 'mlc', bucket: 'mlc_agent_events', token: 'test-token' },
    fetch: async (url, options) => {
      calls.push({ url, options })
      return { ok: true, text: async () => '#datatype,string,long,dateTime:RFC3339,string,string,string,string,string\n#group,false,false,false,false,false,false,false,false\n,result,table,_time,central_received_at,device_id,event_type,event_occurred_at,payload_json\n,,0,2030-01-15T12:05:00.000Z,2030-01-15T12:05:00.000Z,11111111-1111-4111-8111-111111111111,realtime_variables,2030-01-15T12:00:00.000Z,"{""formatVersion"":2,""collectedAt"":""2030-01-15T12:00:00.000Z"",""variables"":{""systemBootedAt"":""2030-01-15T11:00:00.000Z""},""toolVariables"":[{""key"":""videoproj.on"",""type"":""boolean"",""state"":""available"",""readAt"":""2030-01-15T12:00:00.000Z"",""value"":true}]}"\n' }
    },
  })
  const result = await reader.list({ ...filters, type: 'realtime_variables' })
  assert.deepEqual(result, { items: [{ deviceId: filters.deviceId, type: 'realtime_variables', occurredAt: '2030-01-15T12:00:00.000Z', receivedAt: '2030-01-15T12:05:00.000Z', toolVariables: [{ key: 'videoproj.on', type: 'boolean', state: 'available', readAt: '2030-01-15T12:00:00.000Z', value: true }] }], hasMore: false })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://influxdb:8086/api/v2/query?org=mlc')
  assert.match(calls[0].options.body, /mlc_agent_events/)
  assert.match(calls[0].options.body, /realtime_variables/)
  assert.match(calls[0].options.body, /payload_json/)
  assert.doesNotMatch(JSON.stringify(result), /payload_json|test-token/)
})
