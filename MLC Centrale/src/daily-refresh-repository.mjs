import { Client } from 'pg'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const TTL_MS = 5 * 60 * 1_000

function invalid() { const error = new Error('Actualisation quotidienne invalide.'); error.code = 'DAILY_REFRESH_INVALID'; return error }
function requireUuid(value) { if (typeof value !== 'string' || !UUID.test(value)) throw invalid() }
function map(row) {
  if (!row) return null
  return Object.freeze({ requestId: row.request_id, deviceId: row.device_id, state: row.state, requestedAt: new Date(row.requested_at).toISOString(), claimedAt: row.claimed_at ? new Date(row.claimed_at).toISOString() : null, completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null, expiresAt: new Date(row.expires_at).toISOString() })
}

export function createDailyRefreshRepository({ databaseUrl, createClient = (options) => new Client(options) } = {}) {
  if (typeof databaseUrl !== 'string' || databaseUrl.length === 0 || typeof createClient !== 'function') throw invalid()
  async function withClient(work) { const client = createClient({ connectionString: databaseUrl }); try { await client.connect(); return await work(client) } finally { await client.end() } }
  return Object.freeze({
    async request({ requestId, deviceId, requestedBy } = {}) {
      requireUuid(requestId); requireUuid(deviceId)
      if (typeof requestedBy !== 'string' || requestedBy.length < 1 || requestedBy.length > 160) throw invalid()
      return withClient(async (client) => {
        const result = await client.query(
          `INSERT INTO daily_variable_refreshes (request_id, device_id, requested_by, state, requested_at, expires_at)
           VALUES ($1, $2, $3, 'requested', now(), now() + ($4 * interval '1 millisecond'))
           ON CONFLICT (device_id) WHERE state IN ('requested', 'pending') DO UPDATE
           SET request_id = EXCLUDED.request_id, requested_by = EXCLUDED.requested_by, state = 'requested', requested_at = now(), claimed_at = NULL, completed_at = NULL, expires_at = EXCLUDED.expires_at
           RETURNING request_id, device_id, state, requested_at, claimed_at, completed_at, expires_at`,
          [requestId, deviceId, requestedBy, TTL_MS],
        )
        return map(result.rows[0])
      })
    },
    async claim({ deviceId } = {}) {
      requireUuid(deviceId)
      return withClient(async (client) => {
        const result = await client.query(
          `UPDATE daily_variable_refreshes
           SET state = 'pending', claimed_at = now()
           WHERE request_id = (SELECT request_id FROM daily_variable_refreshes WHERE device_id = $1 AND state = 'requested' AND expires_at > now() ORDER BY requested_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED)
           RETURNING request_id, device_id, state, requested_at, claimed_at, completed_at, expires_at`, [deviceId],
        )
        return map(result.rows[0])
      })
    },
    async acceptProof({ requestId, deviceId, completedAt } = {}) {
      requireUuid(requestId); requireUuid(deviceId)
      if (typeof completedAt !== 'string' || Number.isNaN(Date.parse(completedAt))) throw invalid()
      return withClient(async (client) => {
        const result = await client.query(
          `UPDATE daily_variable_refreshes SET state = 'succeeded', completed_at = $3
           WHERE request_id = $1 AND device_id = $2 AND state = 'pending' AND expires_at > now()
           RETURNING request_id, device_id, state, requested_at, claimed_at, completed_at, expires_at`, [requestId, deviceId, completedAt],
        )
        return map(result.rows[0])
      })
    },
    async latest({ deviceId } = {}) {
      requireUuid(deviceId)
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT request_id, device_id, state, requested_at, claimed_at, completed_at, expires_at
           FROM daily_variable_refreshes WHERE device_id = $1 ORDER BY requested_at DESC LIMIT 1`, [deviceId],
        )
        return map(result.rows[0])
      })
    },
    async expire() {
      return withClient(async (client) => client.query("UPDATE daily_variable_refreshes SET state = 'failed' WHERE state IN ('requested', 'pending') AND expires_at <= now()"))
    },
  })
}
