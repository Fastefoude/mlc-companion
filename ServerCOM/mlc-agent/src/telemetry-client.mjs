import http from 'node:http'
import https from 'node:https'
import { loadMtlsIdentity } from './mtls-identity-client.mjs'
import { readDeviceIdFromCertificate } from './device-identity.mjs'
import { projectRealtimeVariables } from './realtime-variables.mjs'
import { isUsableRebootAddress } from './reboot-address.mjs'


const MAX_LOCAL_RESPONSE_BYTES = 64 * 1024
const MAX_CENTRAL_RESPONSE_BYTES = 16 * 1024
const DEFAULT_LOCAL_TIMEOUT_MS = 5_000
const DEFAULT_TIMEOUT_MS = 10_000
const MAX_JSON_DEPTH = 6
const MAX_JSON_NODES = 1_000
const MAX_JSON_KEYS = 128
const MAX_JSON_ARRAY_ITEMS = 128
const MAX_JSON_KEY_LENGTH = 128
const MAX_JSON_STRING_LENGTH = 4_096
const PRIVATE_KEY = /^-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\n[\s\S]+\n-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const HOST = /^[\x21-\x7e]{1,253}$/
const TELEMETRY_KEYS = 'collectedAt,errors,formatVersion,health,host,services,variables'
const AGENT_EVENT_TYPES = new Set(['main_started', 'main_stopped', 'main_failed', 'started', 'stopped', 'enrollment_succeeded', 'enrollment_failed', 'loop_failed', 'telemetry_failed', 'reboot_executed', 'realtime_variables'])
const EVENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function unavailable() {
  const error = new Error('Télémétrie mlc-agent indisponible.')
  error.code = 'MLC_AGENT_TELEMETRY_UNAVAILABLE'
  return error
}

function centralUrl(configuration) {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)
    || !configuration.central || typeof configuration.central !== 'object'
    || typeof configuration.central.baseUrl !== 'string') throw unavailable()
  let url
  try {
    url = new URL(configuration.central.baseUrl)
  } catch {
    throw unavailable()
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password
    || url.search || url.hash || url.pathname !== '/') throw unavailable()
  return url
}

function requireIdentity(identity) {
  if (!identity || typeof identity !== 'object'
    || typeof identity.privateKeyPem !== 'string' || !PRIVATE_KEY.test(identity.privateKeyPem)
    || typeof identity.clientCertificatePem !== 'string' || !CERTIFICATE.test(identity.clientCertificatePem)
    || typeof identity.caCertificatePem !== 'string' || !CERTIFICATE.test(identity.caCertificatePem)) throw unavailable()
  return identity
}

function plainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeJson(value, depth, state) {
  state.nodes += 1
  if (state.nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) throw unavailable()
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw unavailable()
    return value
  }
  if (typeof value === 'string') {
    if (value.length > MAX_JSON_STRING_LENGTH) throw unavailable()
    return value
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_JSON_ARRAY_ITEMS) throw unavailable()
    return Object.freeze(value.map((item) => normalizeJson(item, depth + 1, state)))
  }
  if (!plainRecord(value)) throw unavailable()
  const keys = Object.keys(value)
  if (keys.length > MAX_JSON_KEYS || keys.some((key) => key.length > MAX_JSON_KEY_LENGTH)) throw unavailable()
  const normalized = {}
  for (const key of keys) normalized[key] = normalizeJson(value[key], depth + 1, state)
  return Object.freeze(normalized)
}

function normalizeTelemetry(value) {
  if (!plainRecord(value) || Object.keys(value).sort().join(',') !== TELEMETRY_KEYS
    || value.formatVersion !== 1
    || typeof value.collectedAt !== 'string' || !ISO_UTC.test(value.collectedAt) || Number.isNaN(Date.parse(value.collectedAt))
    || typeof value.host !== 'string' || !HOST.test(value.host)
    || !plainRecord(value.services) || !plainRecord(value.health) || !plainRecord(value.variables)
    || !Array.isArray(value.errors)) throw unavailable()

  const state = { nodes: 0 }
  return Object.freeze({
    formatVersion: 1,
    collectedAt: value.collectedAt,
    host: value.host,
    services: normalizeJson(value.services, 0, state),
    health: normalizeJson(value.health, 0, state),
    variables: normalizeJson(value.variables, 0, state),
    errors: normalizeJson(value.errors, 0, state),
  })
}

function validEventPayload(value, depth = 0) {
  if (depth > 6 || value === null || typeof value === 'boolean') return depth <= 6
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= 1_024
  if (Array.isArray(value)) return value.length <= 64 && value.every((item) => validEventPayload(item, depth + 1))
  if (!plainRecord(value)) return false
  const entries = Object.entries(value)
  return entries.length <= 64 && entries.every(([key, item]) => key.length <= 128
    && !/(token|code|key|path|secret|password)/i.test(key)
    && validEventPayload(item, depth + 1))
}

function normalizeEvents(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) throw unavailable()
  return Object.freeze(value.map((event) => {
    const realtime = event.type === 'realtime_variables'
    let payload
    try {
      payload = realtime ? projectRealtimeVariables(event.payload) : event.payload
    } catch {
      throw unavailable()
    }
    if (!plainRecord(event) || Object.keys(event).sort().join(',') !== 'eventId,occurredAt,payload,type'
      || typeof event.eventId !== 'string' || !EVENT_UUID.test(event.eventId)
      || typeof event.type !== 'string' || !AGENT_EVENT_TYPES.has(event.type)
      || typeof event.occurredAt !== 'string' || !ISO_UTC.test(event.occurredAt) || Number.isNaN(Date.parse(event.occurredAt))
      || !plainRecord(payload) || (!realtime && !validEventPayload(payload))
      || Buffer.byteLength(JSON.stringify(payload), 'utf8') > 2 * 1024) throw unavailable()
    return Object.freeze({ eventId: event.eventId, type: event.type, occurredAt: event.occurredAt, payload })
  }))
}

function readLocalTelemetry(response) {
  return new Promise((resolve, reject) => {
    if (!response || response.statusCode !== 200 || typeof response.on !== 'function') {
      reject(unavailable())
      return
    }
    const contentType = response.headers?.['content-type']
    if (typeof contentType !== 'string' || !/^application\/json(?:;|$)/i.test(contentType)) {
      reject(unavailable())
      return
    }
    const chunks = []
    let size = 0
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      callback(value)
    }
    response.on('data', (chunk) => {
      if (!Buffer.isBuffer(chunk)) {
        finish(reject, unavailable())
        return
      }
      size += chunk.length
      if (size > MAX_LOCAL_RESPONSE_BYTES) finish(reject, unavailable())
      else chunks.push(chunk)
    })
    response.once('error', () => finish(reject, unavailable()))
    response.once('end', () => {
      if (settled) return
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        finish(resolve, normalizeTelemetry(parsed))
      } catch {
        finish(reject, unavailable())
      }
    })
  })
}

function readCentralResponse(response) {
  return new Promise((resolve, reject) => {
    if (!response || (response.statusCode !== 202 && response.statusCode !== 204) || typeof response.on !== 'function') {
      reject(unavailable())
      return
    }
    let size = 0
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      callback(value)
    }
    response.on('data', (chunk) => {
      if (!Buffer.isBuffer(chunk)) {
        finish(reject, unavailable())
        return
      }
      size += chunk.length
      if (size > MAX_CENTRAL_RESPONSE_BYTES) finish(reject, unavailable())
    })
    response.once('error', () => finish(reject, unavailable()))
    response.once('end', () => finish(resolve, Object.freeze({ accepted: true })))
  })
}

function boundedRequest({ request, options, timeoutMs, write, parseResponse }) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      callback(value)
    }
    const clientRequest = request(options, (response) => {
      parseResponse(response).then(
        (value) => finish(resolve, value),
        (error) => finish(reject, error),
      )
    })
    if (!clientRequest || typeof clientRequest.once !== 'function' || typeof clientRequest.end !== 'function'
      || (write !== null && typeof clientRequest.write !== 'function')) {
      finish(reject, unavailable())
      return
    }
    timer = setTimeout(() => {
      try {
        clientRequest.destroy?.()
      } catch {
        // détail technique interne
      }
      finish(reject, unavailable())
    }, timeoutMs)
    timer.unref?.()
    clientRequest.once('error', () => finish(reject, unavailable()))
    if (write !== null) clientRequest.write(write)
    clientRequest.end()
  })
}

export function createServerComTelemetryClient({
  loadIdentity = loadMtlsIdentity,
  readCertificateDeviceId = readDeviceIdFromCertificate,
  localRequest = http.request,
  request = https.request,
  bootIdentity = null,
  localTimeoutMs = DEFAULT_LOCAL_TIMEOUT_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof loadIdentity !== 'function' || typeof readCertificateDeviceId !== 'function' || typeof localRequest !== 'function' || typeof request !== 'function'
    || (bootIdentity !== null && typeof bootIdentity?.read !== 'function')
    || !Number.isInteger(localTimeoutMs) || localTimeoutMs < 1 || localTimeoutMs > 60_000
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw unavailable()

  return Object.freeze({
    async announceRebootDestination({ configuration, host } = {}) {
      try {
        const url = centralUrl(configuration)
        const identity = requireIdentity(loadIdentity())
        if (!isUsableRebootAddress(host)) throw unavailable()
        const body = JSON.stringify({ host })
        return await boundedRequest({
          request,
          options: {
            protocol: 'https:', hostname: url.hostname, port: url.port || undefined, servername: url.hostname,
            method: 'POST', path: '/api/agent/v1/mtls/reboot-destination',
            ca: identity.caCertificatePem, cert: identity.clientCertificatePem, key: identity.privateKeyPem,
            rejectUnauthorized: true, minVersion: 'TLSv1.3',
            headers: { accept: 'application/json', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
          },
          timeoutMs, write: body, parseResponse: async (response) => {
            if (response?.statusCode !== 204) throw unavailable()
            return readCentralResponse(response)
          },
        })
      } catch { throw unavailable() }
    },
    async publish({ configuration } = {}) {
      try {
        const url = centralUrl(configuration)
        const identity = requireIdentity(loadIdentity())
        const telemetry = await boundedRequest({
          request: localRequest,
          options: {
            protocol: 'http:',
            hostname: '127.0.0.1',
            port: 3110,
            method: 'GET',
            path: '/api/telemetry/v1/status',
            headers: { accept: 'application/json' },
          },
          timeoutMs: localTimeoutMs,
          write: null,
          parseResponse: readLocalTelemetry,
        })
        const bootId = bootIdentity ? await bootIdentity.read() : null
        const report = bootId === null ? telemetry : Object.freeze({ ...telemetry, variables: Object.freeze({ ...telemetry.variables, bootId }) })
        const body = JSON.stringify(report)
        return await boundedRequest({
          request,
          options: {
            protocol: 'https:',
            hostname: url.hostname,
            port: url.port || undefined,
            servername: url.hostname,
            method: 'POST',
            path: '/api/agent/v1/mtls/status',
            ca: identity.caCertificatePem,
            cert: identity.clientCertificatePem,
            key: identity.privateKeyPem,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.3',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body),
            },
          },
          timeoutMs,
          write: body,
          parseResponse: readCentralResponse,
        })
      } catch (error) {
        if (error?.code === 'MLC_AGENT_TELEMETRY_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
    async publishEvents({ configuration, events, expectedDeviceId } = {}) {
      try {
        const url = centralUrl(configuration)
        const identity = requireIdentity(loadIdentity())
        if (expectedDeviceId !== undefined && (typeof expectedDeviceId !== 'string' || readCertificateDeviceId(identity.clientCertificatePem) !== expectedDeviceId)) throw unavailable()
        const body = JSON.stringify({ events: normalizeEvents(events) })
        return await boundedRequest({
          request,
          options: {
            protocol: 'https:', hostname: url.hostname, port: url.port || undefined, servername: url.hostname,
            method: 'POST', path: '/api/agent/v1/mtls/events',
            ca: identity.caCertificatePem, cert: identity.clientCertificatePem, key: identity.privateKeyPem,
            rejectUnauthorized: true, minVersion: 'TLSv1.3',
            headers: { accept: 'application/json', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
          },
          timeoutMs, write: body, parseResponse: readCentralResponse,
        })
      } catch (error) {
        if (error?.code === 'MLC_AGENT_TELEMETRY_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
  })
}
