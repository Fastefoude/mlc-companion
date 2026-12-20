import { Client } from 'pg'

function unavailable() {
  const error = new Error('Événements agent indisponibles.')
  error.code = 'AGENT_EVENT_REPOSITORY_UNAVAILABLE'
  return error
}

function timestamp(value) {
  const milliseconds = new Date(value).getTime()
  return Number.isNaN(milliseconds) ? null : milliseconds
}

function compareEvents(left, right) {
  const leftOccurredAt = timestamp(left.occurred_at)
  const rightOccurredAt = timestamp(right.occurred_at)
  if (leftOccurredAt === null || rightOccurredAt === null) throw unavailable()
  if (leftOccurredAt !== rightOccurredAt) return leftOccurredAt - rightOccurredAt
  const leftReceivedAt = timestamp(left.received_at)
  const rightReceivedAt = timestamp(right.received_at)
  if (leftReceivedAt === null || rightReceivedAt === null) throw unavailable()
  return leftReceivedAt - rightReceivedAt
}

function compareVariableVersions(left, right) {
  const leftReadAt = timestamp(left.variable.readAt)
  const rightReadAt = timestamp(right.variable.readAt)
  if (leftReadAt === null || rightReadAt === null) throw unavailable()
  if (leftReadAt !== rightReadAt) return leftReadAt - rightReadAt
  return compareEvents(left.event, right.event)
}

function mergeRealtimeVariableEvents(rows, deviceId) {
  const events = [...rows].sort(compareEvents)
  if (events.length === 0) return null
  const variablesByKey = new Map()
  for (const event of events) {
    const toolVariables = event?.payload?.toolVariables
    if (!Array.isArray(toolVariables)) continue
    for (const variable of toolVariables) {
      if (!variable || typeof variable.key !== 'string') throw unavailable()
      const existing = variablesByKey.get(variable.key)
      const candidate = { event, variable }
      if (!existing || compareVariableVersions(existing, candidate) <= 0) variablesByKey.set(variable.key, candidate)
    }
  }
  const latest = events.at(-1)
  const receivedAt = new Date(latest.received_at)
  if (Number.isNaN(receivedAt.getTime())) throw unavailable()
  return Object.freeze({
    deviceId,
    receivedAt: receivedAt.toISOString(),
    payload: Object.freeze({
      ...latest.payload,
      toolVariables: Object.freeze([...variablesByKey.values()].map(({ variable }) => ({ ...variable })).sort((left, right) => left.key.localeCompare(right.key))),
    }),
  })
}

export function createAgentEventRepository({ databaseUrl, createClient = (options) => new Client(options) } = {}) {
  if (typeof databaseUrl !== 'string' || databaseUrl.length === 0 || typeof createClient !== 'function') throw unavailable()
  async function withClient(work) {
    const client = createClient({ connectionString: databaseUrl })
    try { await client.connect(); return await work(client) } finally { await client.end() }
  }
  return Object.freeze({
    async latestRealtimeVariables({ deviceId } = {}) {
      if (typeof deviceId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) throw unavailable()
      try {
        return await withClient(async (client) => {
          const result = await client.query(
            `SELECT payload, occurred_at, received_at FROM agent_events
             WHERE device_id = $1 AND type = 'realtime_variables'
             ORDER BY occurred_at ASC, received_at ASC`, [deviceId],
          )
          return mergeRealtimeVariableEvents(result.rows, deviceId)
        })
      } catch (error) {
        if (error?.code === 'AGENT_EVENT_REPOSITORY_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
    async recordBatch({ deviceId, events } = {}) {
      if (typeof deviceId !== 'string' || !Array.isArray(events)) throw unavailable()
      try {
        return await withClient(async (client) => {
          let inserted = 0
          const insertedEvents = []
          for (const event of events) {
            const result = await client.query(
              `INSERT INTO agent_events (device_id, event_id, type, payload, occurred_at)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (device_id, event_id) DO NOTHING
               RETURNING event_id, received_at`,
              [deviceId, event.eventId, event.type, event.payload, event.occurredAt],
            )
            inserted += result.rowCount
            if (result.rowCount === 1) {
              const receivedAt = new Date(result.rows[0]?.received_at)
              if (Number.isNaN(receivedAt.getTime())) throw unavailable()
              insertedEvents.push(Object.freeze({ ...event, receivedAt: receivedAt.toISOString() }))
            }
          }
          return Object.freeze({ inserted, events: Object.freeze(insertedEvents) })
        })
      } catch (error) {
        if (error?.code === '23503') {
          const unknown = new Error('Appareil agent inconnu.')
          unknown.code = 'AGENT_EVENT_DEVICE_UNKNOWN'
          throw unknown
        }
        if (error?.code === 'AGENT_EVENT_DEVICE_UNKNOWN') throw error
        throw unavailable()
      }
    },
    async purgeExpired() {
      try {
        return await withClient(async (client) => {
          const result = await client.query("DELETE FROM agent_events WHERE received_at < now() - interval '7 days'")
          return result.rowCount
        })
      } catch { throw unavailable() }
    },
  })
}
