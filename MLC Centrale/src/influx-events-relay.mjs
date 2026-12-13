import { normalizeInfluxEventsHostname } from './influx-events-url.mjs'

function escapeTag(value) {
  return String(value).replaceAll('\\', '\\\\').replaceAll(',', '\\,').replaceAll('=', '\\=').replaceAll(' ', '\\ ')
}

function escapeField(value) {
  return JSON.stringify(value).slice(1, -1).replaceAll('\\n', '\\n')
}

function requireEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new Error('Un événement InfluxDB est requis.')
  }
  for (const name of ['deviceId', 'eventId', 'type', 'occurredAt', 'receivedAt']) {
    if (typeof event[name] !== 'string' || event[name].length === 0) {
      throw new Error(`event.${name} est requis.`)
    }
  }
  if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) {
    throw new Error('event.payload doit être un objet.')
  }
}

function buildLine(event) {
  const payload = JSON.stringify(event.payload)
  const occurredAtMilliseconds = Date.parse(event.occurredAt)
  const receivedAtMilliseconds = Date.parse(event.receivedAt)
  if (Number.isNaN(occurredAtMilliseconds)) throw new Error('event.occurredAt doit être une date ISO valide.')
  if (Number.isNaN(receivedAtMilliseconds)) throw new Error('event.receivedAt doit être une date ISO valide.')
  // La clé du point est stable : InfluxDB remplace une reprise au lieu d'ajouter un doublon.
  const timestampNanoseconds = BigInt(receivedAtMilliseconds) * 1_000_000n
  return [
    `agent_event,device_id=${escapeTag(event.deviceId)},event_id=${escapeTag(event.eventId)},event_type=${escapeTag(event.type)}`,
    `payload_json="${escapeField(payload)}",event_occurred_at="${escapeField(event.occurredAt)}",central_received_at="${escapeField(event.receivedAt)}"`,
    timestampNanoseconds.toString(),
  ].join(' ')
}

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

/**
 * Relais interne, désactivé si la configuration est absente. Il n'est pas
 * raccordé à une route HTTP : le futur worker d'outbox sera son seul appelant.
 */
export function createInfluxEventsRelay({ config, fetch = globalThis.fetch, now = () => new Date(), report = () => {} } = {}) {
  if (config === null || config === undefined) {
    return Object.freeze({
      async relay() { return { relayed: false, reason: 'disabled' } },
      metrics() { return { failures: 0, queued: 0, oldestQueuedAgeMilliseconds: null } },
    })
  }
  if (typeof fetch !== 'function') throw new Error('fetch est requis pour le relais InfluxDB.')
  if (!config || typeof config !== 'object' || typeof config.org !== 'string' || config.org.length === 0
    || typeof config.bucket !== 'string' || config.bucket.length === 0
    || typeof config.token !== 'string' || config.token.length === 0) {
    throw new Error('La configuration du relais InfluxDB est invalide.')
  }

  const baseUrl = normalizeBaseUrl(config.url)
  const writeUrl = new URL('/api/v2/write', `${baseUrl}/`)
  writeUrl.searchParams.set('org', config.org)
  writeUrl.searchParams.set('bucket', config.bucket)
  writeUrl.searchParams.set('precision', 'ns')
  let failures = 0

  return Object.freeze({
    async relay(event) {
      requireEvent(event)
      const response = await fetch(writeUrl.toString(), {
        method: 'POST',
        headers: {
          Authorization: `Token ${config.token}`,
          'Content-Type': 'text/plain; charset=utf-8',
        },
        body: buildLine(event),
      })
      if (!response || response.ok !== true) {
        failures += 1
        const status = Number.isInteger(response?.status) ? response.status : 0
        report(Object.freeze({ kind: 'influx_events_write_failed', status }))
        throw new Error('InfluxDB a refusé l écriture de l événement.')
      }
      return { relayed: true }
    },
    metrics() {
      return { failures, queued: 0, oldestQueuedAgeMilliseconds: null }
    },
  })
}
