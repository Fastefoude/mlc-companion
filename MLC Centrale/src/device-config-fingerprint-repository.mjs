import { Client } from 'pg'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256_PATTERN = /^[a-f0-9]{64}$/

function unavailable() {
  const error = new Error('Empreintes de configuration indisponibles.')
  error.code = 'DEVICE_CONFIG_FINGERPRINT_REPOSITORY_UNAVAILABLE'
  return error
}

function map(row) {
  return Object.freeze({
    deviceId: row.device_id,
    projectionSha256: row.projection_sha256,
    pulledAt: row.pulled_at,
    divergenceCount: row.divergence_count,
  })
}

export function createDeviceConfigFingerprintRepository({ databaseUrl, createClient = (options) => new Client(options) } = {}) {
  if (typeof databaseUrl !== 'string' || databaseUrl.length === 0 || typeof createClient !== 'function') throw unavailable()
  async function withClient(work) {
    const client = createClient({ connectionString: databaseUrl })
    try { await client.connect(); return await work(client) } finally { await client.end() }
  }
  function valid(deviceId, projectionSha256) {
    return typeof deviceId === 'string' && UUID_PATTERN.test(deviceId) && typeof projectionSha256 === 'string' && SHA256_PATTERN.test(projectionSha256)
  }
  return Object.freeze({
    async isReady() {
      try {
        return await withClient(async (client) => {
          const result = await client.query("SELECT to_regclass('public.device_config_fingerprints') AS relation")
          return result.rows[0]?.relation === 'device_config_fingerprints'
        })
      } catch { return false }
    },
    async get({ deviceId } = {}) {
      if (typeof deviceId !== 'string' || !UUID_PATTERN.test(deviceId)) throw unavailable()
      try {
        return await withClient(async (client) => {
          const result = await client.query(
            'SELECT device_id, projection_sha256, pulled_at, divergence_count FROM device_config_fingerprints WHERE device_id = $1',
            [deviceId],
          )
          return result.rowCount === 1 ? map(result.rows[0]) : null
        })
      } catch { throw unavailable() }
    },
    async upsert({ deviceId, projectionSha256, diverged = false } = {}) {
      if (!valid(deviceId, projectionSha256) || typeof diverged !== 'boolean') throw unavailable()
      try {
        return await withClient(async (client) => {
          const result = await client.query(
            `INSERT INTO device_config_fingerprints (device_id, projection_sha256, pulled_at, divergence_count)
             VALUES ($1, $2, now(), CASE WHEN $3 THEN 1 ELSE 0 END)
             ON CONFLICT (device_id) DO UPDATE SET
               projection_sha256 = EXCLUDED.projection_sha256,
               pulled_at = EXCLUDED.pulled_at,
               divergence_count = device_config_fingerprints.divergence_count + CASE WHEN $3 THEN 1 ELSE 0 END
             RETURNING device_id, projection_sha256, pulled_at, divergence_count`,
            [deviceId, projectionSha256, diverged],
          )
          return map(result.rows[0])
        })
      } catch { throw unavailable() }
    },
  })
}
