import { Client } from 'pg'

function requireBoundedString(value, field, maximum) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} doit contenir entre 1 et ${maximum} caractères.`)
  }
}

function normalizeReport(input) {
  requireBoundedString(input.id, 'id', 36)
  requireBoundedString(input.deviceId, 'deviceId', 36)
  if (!input.report || typeof input.report !== 'object' || Array.isArray(input.report)) {
    throw new Error('report doit être un objet.')
  }
  requireBoundedString(input.report.collectedAt, 'report.collectedAt', 64)
  if (Number.isNaN(Date.parse(input.report.collectedAt))) {
    throw new Error('report.collectedAt est invalide.')
  }
  return { id: input.id, deviceId: input.deviceId, report: input.report }
}

function mapDeviceReport(row) {
  if (!row) return null
  return {
    id: row.id,
    deviceId: row.device_id,
    collectedAt: row.collected_at,
    receivedAt: row.received_at,
    report: row.report,
  }
}

export function createDeviceReportRepository({
  databaseUrl,
  createClient = (options) => new Client(options),
}) {
  async function withClient(work) {
    const client = createClient({ connectionString: databaseUrl })
    try {
      await client.connect()
      return await work(client)
    } finally {
      await client.end()
    }
  }

  return Object.freeze({
    async findLatestByDeviceId(deviceId) {
      requireBoundedString(deviceId, 'deviceId', 36)
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT collected_at, received_at,
                  report ->> 'host' AS host,
                  report -> 'services' AS services,
                  report #>> '{variables,systemBootedAt}' AS system_booted_at,
                  jsonb_build_object(
                    'cpuPercent', report #> '{health,cpuPercent}',
                    'memoryPercent', report #> '{health,memoryPercent}',
                    'temperatureC', report #> '{health,temperatureC}',
                    'diskPercent', report #> '{health,diskPercent}',
                    'temperatureState', report #> '{health,temperatureState}',
                    'overallState', report #> '{health,overallState}'
                  ) AS health
           FROM device_reports
           WHERE device_id = $1
           ORDER BY collected_at DESC
           LIMIT 1`,
          [deviceId],
        )
        const row = result.rows[0]
        if (!row) return null
        return {
          collectedAt: row.collected_at,
          receivedAt: row.received_at,
          host: row.host,
          services: row.services,
          variables: { systemBootedAt: row.system_booted_at },
          health: row.health,
        }
      })
    },
    async record(input) {
      const entry = normalizeReport(input)
      return withClient(async (client) => {
        const result = await client.query(
          `WITH inserted_report AS (
             INSERT INTO device_reports (id, device_id, collected_at, report, received_at)
             VALUES ($1, $2, $3, $4, now())
             RETURNING id, device_id, collected_at, report, received_at
           ), updated_device AS (
             UPDATE devices
             SET last_seen_at = (SELECT received_at FROM inserted_report), updated_at = now()
             WHERE id = $2
             RETURNING id
           )
           SELECT inserted_report.id, inserted_report.device_id, inserted_report.collected_at,
                  inserted_report.report, inserted_report.received_at
           FROM inserted_report
           JOIN updated_device ON true`,
          [entry.id, entry.deviceId, entry.report.collectedAt, entry.report],
        )
        if (!result.rows[0]) throw new Error('Mise à jour de la dernière activité incohérente.')
        return mapDeviceReport(result.rows[0])
      })
    },
  })
}
