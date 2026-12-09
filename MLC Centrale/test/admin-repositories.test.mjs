import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceRepository } from '../src/device-repository.mjs'
import { createOperationRepository } from '../src/operation-repository.mjs'
import { createEnrollmentRepository } from '../src/enrollment-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'

function clientWith(results) {
  const calls = []
  let index = 0
  return { calls, client: { async connect() { calls.push('connect') }, async query(sql, parameters = []) { calls.push({ sql, parameters }); return results[index++] ?? { rows: [], rowCount: 0 } }, async end() { calls.push('end') } } }
}

test('device repository lit une page non sensible et un détail incluant lastSeenAt', async () => {
  const fake = clientWith([
    { rows: [{ id: deviceId, device_public_id: 'mlc-pi-001', display_name: 'Pi A', enrollment_state: 'pending', last_seen_at: null, reported_versions: {}, group_id: null, total_count: '1' }] },
    { rows: [{ id: deviceId, device_public_id: 'mlc-pi-001', display_name: 'Pi A', enrollment_state: 'pending', last_seen_at: null, reported_versions: {}, group_id: null }] },
  ])
  const repository = createDeviceRepository({ databaseUrl: 'postgresql://example', createClient: () => fake.client })
  const listed = await repository.list({ limit: 25, offset: 0 })
  const found = await repository.findById(deviceId)
  assert.deepEqual(listed.page, { limit: 25, offset: 0, total: 1 })
  assert.equal(listed.items[0].lastSeenAt, null)
  assert.equal(found.id, deviceId)
  assert.match(fake.calls[1].sql, /COUNT\(\*\) OVER/i)
  assert.deepEqual(fake.calls[1].parameters, [25, 0, false])
  assert.match(fake.calls[4].sql, /WHERE id = \$1/i)
})

test('operation repository liste les opérations avec filtres administratifs et pagination', async () => {
  const fake = clientWith([{ rows: [{ id: '22222222-2222-4222-8222-222222222222', device_id: deviceId, adapter_kind: 'companion', action: 'install', artifact_id: null, idempotency_key: 'key', state: 'queued', lease_owner: null, lease_expires_at: null, attempt: 0, requested_by: 'operator', total_count: '1' }] }])
  const repository = createOperationRepository({ databaseUrl: 'postgresql://example', createClient: () => fake.client })
  const listed = await repository.list({ deviceId, state: 'queued', limit: 25, offset: 0 })
  assert.equal(listed.items[0].state, 'queued')
  assert.deepEqual(listed.page, { limit: 25, offset: 0, total: 1 })
  assert.match(fake.calls[1].sql, /device_id = \$1/i)
  assert.match(fake.calls[1].sql, /state = \$2/i)
  assert.deepEqual(fake.calls[1].parameters, [deviceId, 'queued', 25, 0])
})

test('enrollment repository liste les invitations sans sélectionner token_hash', async () => {
  const fake = clientWith([{ rows: [{ id: '33333333-3333-4333-8333-333333333333', device_id: deviceId, expires_at: '2030-01-01T00:15:00.000Z', consumed_at: null, revoked_at: null, created_at: '2030-01-01T00:00:00.000Z' }] }])
  const repository = createEnrollmentRepository({ databaseUrl: 'postgresql://example', createClient: () => fake.client })
  const invitations = await repository.listInvitations(deviceId)
  assert.equal(invitations.length, 1)
  assert.equal(invitations[0].deviceId, deviceId)
  assert.doesNotMatch(fake.calls[1].sql, /token_hash/i)
})
