import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceConfigFingerprintRepository } from '../src/device-config-fingerprint-repository.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'

test('le repository persiste uniquement sha256 et horodatage de la projection', async () => {
  const queries = []
  const repository = createDeviceConfigFingerprintRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => ({
      connect: async () => {},
      end: async () => {},
      query: async (sql, values) => { queries.push({ sql, values }); return { rowCount: 1, rows: [{ device_id: DEVICE_ID, projection_sha256: 'a'.repeat(64), pulled_at: '2026-12-12T00:00:00.000Z', divergence_count: 0 }] } },
    }),
  })

  const stored = await repository.upsert({ deviceId: DEVICE_ID, projectionSha256: 'a'.repeat(64), diverged: false })

  assert.deepEqual(stored, { deviceId: DEVICE_ID, projectionSha256: 'a'.repeat(64), pulledAt: '2026-12-12T00:00:00.000Z', divergenceCount: 0 })
  assert.match(queries[0].sql, /INSERT INTO device_config_fingerprints/i)
  assert.doesNotMatch(queries[0].sql, /projection\s+JSON|configuration|token|secret|credential|password/i)
})
