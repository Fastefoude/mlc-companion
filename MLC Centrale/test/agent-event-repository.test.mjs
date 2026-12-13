import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentEventRepository } from '../src/agent-event-repository.mjs'

const EVENT = Object.freeze({ eventId: '22222222-2222-4222-8222-222222222222', type: 'reboot_executed', occurredAt: '2030-01-15T12:00:00.000Z', payload: Object.freeze({ bootId: '33333333-3333-4333-8333-333333333333' }) })

test('agent events insère idempotemment par appareil, expose les événements persistés et purge le tampon de sept jours', async () => {
  const calls = []
  const receivedAt = new Date('2030-01-15T12:05:00.000Z')
  const client = {
    async connect() {}, async end() {},
    async query(sql, values) { calls.push([sql, values]); return /DELETE/.test(sql) ? { rowCount: 4, rows: [] } : { rowCount: 1, rows: [{ event_id: EVENT.eventId, received_at: receivedAt }] } },
  }
  const repository = createAgentEventRepository({ databaseUrl: 'postgresql://fixture', createClient: () => client })
  assert.deepEqual(await repository.recordBatch({ deviceId: '11111111-1111-4111-8111-111111111111', events: [EVENT] }), {
    inserted: 1,
    events: [{ ...EVENT, receivedAt: '2030-01-15T12:05:00.000Z' }],
  })
  assert.equal(await repository.purgeExpired(), 4)
  assert.match(calls[0][0], /INSERT INTO agent_events/i)
  assert.match(calls[0][0], /ON CONFLICT \(device_id, event_id\) DO NOTHING/i)
  assert.match(calls[0][0], /RETURNING event_id, received_at/i)
  assert.deepEqual(calls[0][1], ['11111111-1111-4111-8111-111111111111', EVENT.eventId, EVENT.type, EVENT.payload, EVENT.occurredAt])
  assert.match(calls[1][0], /DELETE FROM agent_events/i)
  assert.match(calls[1][0], /interval '7 days'/i)
})

test('agent events traduit uniquement la FK appareil en résultat explicite', async () => {
  const client = { async connect() {}, async end() {}, async query() { throw Object.assign(new Error('fk'), { code: '23503' }) } }
  const repository = createAgentEventRepository({ databaseUrl: 'postgresql://fixture', createClient: () => client })
  await assert.rejects(repository.recordBatch({ deviceId: '11111111-1111-4111-8111-111111111111', events: [EVENT] }), { code: 'AGENT_EVENT_DEVICE_UNKNOWN' })
})
