import { normalizeInfluxEventsHostname } from './influx-events-url.mjs'

const ALLOWED_INFLUX_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', 'influxdb'])

function normalizeBaseUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('L URL InfluxDB doit être une origine HTTP(S) sans identifiants.')
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('L URL InfluxDB doit être une origine HTTP(S) sans identifiants.')
  }
  if (!ALLOWED_INFLUX_HOSTS.has(normalizeInfluxEventsHostname(parsed.hostname))) {
    throw new Error('L URL InfluxDB doit viser le relais local sans identifiants.')
  }
  return parsed.origin
}

function fluxString(value) {
  return JSON.stringify(value)
}

function parseCsvLine(line) {
  const values = []
  let value = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (quoted && character === '"' && line[index + 1] === '"') {
      value += '"'
      index += 1
    } else if (character === '"') {
      quoted = !quoted
    } else if (character === ',' && !quoted) {
      values.push(value)
      value = ''
    } else {
      value += character
    }
  }
  values.push(value)
  return values
}

function parseRows(csv) {
  const lines = String(csv).split(/\r?\n/).filter((line) => line.length > 0 && !line.startsWith('#'))
  const headerIndex = lines.findIndex((line) => line.includes('_time'))
  if (headerIndex < 0) return []
  const headers = parseCsvLine(lines[headerIndex])
  return lines.slice(headerIndex + 1).map(parseCsvLine).map((values) => Object.fromEntries(headers.map((name, index) => [name, values[index] ?? ''])))
}

function validTimestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && !Number.isNaN(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value
}

function eventFromRow(row) {
  const occurredAt = row.event_occurred_at
  const receivedAt = row.central_received_at || row._time
  if (typeof row.device_id !== 'string' || typeof row.event_type !== 'string' || !validTimestamp(occurredAt) || !validTimestamp(receivedAt)) return null
  return Object.freeze({ deviceId: row.device_id, type: row.event_type, occurredAt, receivedAt })
}

function queryFor({ deviceId, type, from, to, limit, offset }, bucket) {
  const clauses = [
    `from(bucket: ${fluxString(bucket)})`,
    `range(start: ${fluxString(from)}${to ? `, stop: ${fluxString(to)}` : ''})`,
    `filter(fn: (r) => r._measurement == "agent_event" and r.device_id == ${fluxString(deviceId)})`,
  ]
  if (type) clauses.push(`filter(fn: (r) => r.event_type == ${fluxString(type)})`)
  clauses.push(
    'pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")',
    'keep(columns: ["_time", "device_id", "event_type", "event_occurred_at", "central_received_at"])',
    'sort(columns: ["_time"], desc: true)',
    `limit(n: ${limit + 1}, offset: ${offset})`,
  )
  return clauses.join(' |> ')
}

/** Lecture long terme uniquement. Aucun fallback PostgreSQL n'est autorisé. */
export function createInfluxEventsReader({ config, fetch = globalThis.fetch } = {}) {
  if (config === null || config === undefined) {
    return Object.freeze({ enabled: false, async list() { return { items: [], hasMore: false } } })
  }
  if (!config || typeof config !== 'object' || typeof config.org !== 'string' || config.org.length === 0
    || typeof config.bucket !== 'string' || config.bucket.length === 0 || typeof config.token !== 'string' || config.token.length === 0) {
    throw new Error('La configuration du lecteur InfluxDB est invalide.')
  }
  if (typeof fetch !== 'function') throw new Error('fetch est requis pour le lecteur InfluxDB.')
  const baseUrl = normalizeBaseUrl(config.url)
  const queryUrl = new URL('/api/v2/query', `${baseUrl}/`)
  queryUrl.searchParams.set('org', config.org)

  return Object.freeze({
    enabled: true,
    async list(filters) {
      const response = await fetch(queryUrl.toString(), {
        method: 'POST',
        headers: { Authorization: `Token ${config.token}`, 'Content-Type': 'application/json', Accept: 'text/csv' },
        body: JSON.stringify({ query: queryFor(filters, config.bucket), type: 'flux' }),
      })
      if (!response || response.ok !== true || typeof response.text !== 'function') throw new Error('InfluxDB est indisponible.')
      const events = parseRows(await response.text()).map(eventFromRow).filter(Boolean)
      return Object.freeze({ items: events.slice(0, filters.limit), hasMore: events.length > filters.limit })
    },
  })
}
