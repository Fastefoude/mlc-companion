import fs from 'node:fs'
import http from 'node:http'
import { createHash } from 'node:crypto'

const TOKEN = /^[a-f0-9]{64}$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const VERSION = /^[\x20-\x7e]{1,128}$/
const VARIABLE_KEY = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$/
const SENSITIVE_KEY = /(?:token|code|key|secret|password|credential|authorization|auth|cookie|certificate)/i
const TOKEN_PATH = '/etc/mlc-agent/realtime-variables-token'
const NAMESPACE = '7c58b6c3-8b7d-5d43-b782-2a0d0a2848ba'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function unavailable(category = 'unavailable', diagnostic = null) {
  const error = new Error('MLC_AGENT_REALTIME_VARIABLES_UNAVAILABLE')
  error.code = 'MLC_AGENT_REALTIME_VARIABLES_UNAVAILABLE'
  error.category = category
  if (diagnostic !== null) error.realtimeVariablesDiagnostic = Object.freeze(diagnostic)
  return error
}

function validInstant(value) {
  return typeof value === 'string' && ISO_UTC.test(value) && !Number.isNaN(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value
}

function validCollection(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === 'completedAt,deviceId,kind,requestId'
    && value.kind === 'daily-refresh' && UUID.test(value.requestId) && UUID.test(value.deviceId) && validInstant(value.completedAt)
}

function validToolVariable(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.key !== 'string'
    || !VARIABLE_KEY.test(item.key) || SENSITIVE_KEY.test(item.key)
    || !['boolean', 'number', 'string'].includes(item.type)
    || !['available', 'pending', 'error'].includes(item.state) || !validInstant(item.readAt)
    || (item.label !== undefined && (typeof item.label !== 'string' || item.label.length > 128))
    || (item.unit !== undefined && (typeof item.unit !== 'string' || item.unit.length < 1 || item.unit.length > 32))) return false
  const metadata = []
  if (item.label !== undefined) metadata.push('label')
  if (item.unit !== undefined) metadata.push('unit')
  const keys = Object.keys(item).sort().join(',')
  if (item.state === 'available') return keys === ['key', 'readAt', 'state', 'type', 'value', ...metadata].sort().join(',') && typeof item.value === item.type
    && (item.type !== 'number' || Number.isFinite(item.value)) && (item.type !== 'string' || item.value.length <= 1024)
  if (item.state === 'pending') return keys === ['key', 'readAt', 'state', 'type', ...metadata].sort().join(',')
  return keys === ['error', 'key', 'readAt', 'state', 'type', ...metadata].sort().join(',') && typeof item.error === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(item.error)
}

export function projectRealtimeVariables(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !validInstant(value.collectedAt)
    || !value.variables || typeof value.variables !== 'object' || Array.isArray(value.variables) || !validInstant(value.variables.systemBootedAt)) throw unavailable('validation')
  const variables = { systemBootedAt: value.variables.systemBootedAt }
  if (value.formatVersion === 1) {
    if (typeof value.variables['companion.version'] === 'string' && VERSION.test(value.variables['companion.version'])) variables['companion.version'] = value.variables['companion.version']
    const legacy = Object.freeze({ formatVersion: 1, collectedAt: value.collectedAt, variables: Object.freeze(variables) })
    if (Buffer.byteLength(JSON.stringify(legacy), 'utf8') > 2 * 1024) throw unavailable('validation')
    return legacy
  }
  if (value.formatVersion !== 2 || !['collectedAt,formatVersion,toolVariables,variables', 'collectedAt,collection,formatVersion,toolVariables,variables'].includes(Object.keys(value).sort().join(','))
    || !Array.isArray(value.toolVariables) || value.toolVariables.length > 64 || !value.toolVariables.every(validToolVariable)
    || new Set(value.toolVariables.map((item) => item.key)).size !== value.toolVariables.length
    || (value.collection !== undefined && !validCollection(value.collection))) throw unavailable('validation')
  const result = Object.freeze({ formatVersion: 2, collectedAt: value.collectedAt, variables: Object.freeze(variables), toolVariables: Object.freeze(value.toolVariables.map((item) => Object.freeze({ ...item }))), ...(value.collection ? { collection: Object.freeze({ ...value.collection }) } : {}) })
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 2 * 1024) throw unavailable('validation')
  return result
}

// UUIDv5(namespace DNS-derived constant, deviceId:bootId:collectedAt), RFC 4122 bits.
export function realtimeVariablesEventId(deviceId, bootId, collectedAt) {
  if (typeof deviceId !== 'string' || typeof bootId !== 'string' || !validInstant(collectedAt)) throw unavailable('validation')
  const namespace = Buffer.from(NAMESPACE.replace(/-/g, ''), 'hex')
  const digest = createHash('sha1').update(namespace).update(`${deviceId}:${bootId}:${collectedAt}`, 'utf8').digest().subarray(0, 16)
  digest[6] = (digest[6] & 0x0f) | 0x50
  digest[8] = (digest[8] & 0x3f) | 0x80
  const hex = digest.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function readResponse(response) {
  return new Promise((resolve, reject) => {
    if (!response) return reject(unavailable('http_status', { code: 'no_response' }))
    const httpStatus = response.statusCode
    if (!Number.isInteger(httpStatus) || httpStatus !== 200) {
      return reject(unavailable('http_status', { code: 'http_status', ...(Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}) }))
    }
    if (!/^application\/json(?:;|$)/i.test(response.headers?.['content-type'] || '')) return reject(unavailable('http_status', { code: 'content_type', contentTypeJson: false }))
    const parts = []; let size = 0
    response.on('data', (part) => { size += part.length; if (size > 2 * 1024) reject(unavailable('validation')); else parts.push(part) })
    response.once('error', () => reject(unavailable('transport')))
    response.once('end', () => { try { resolve(projectRealtimeVariables(JSON.parse(Buffer.concat(parts).toString('utf8')))) } catch (error) { reject(error?.code ? error : unavailable('validation')) } })
  })
}

export function createRealtimeVariablesPuller({ readFile = fs.readFileSync, request = http.request, tokenPath = TOKEN_PATH, timeoutMs = 5000 } = {}) {
  if (typeof readFile !== 'function' || typeof request !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw unavailable()
  return Object.freeze({
    async pull({ collection = null } = {}) {
      if (collection !== null && !validCollection(collection)) throw unavailable('validation')
      let token
      try { token = readFile(tokenPath, 'utf8').trim() } catch { throw unavailable('auth') }
      if (!TOKEN.test(token)) throw unavailable('auth')
      return new Promise((resolve, reject) => {
        let settled = false
        const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value) } }
        let req
        try { req = request({ protocol: 'http:', hostname: '127.0.0.1', port: 3000, method: 'GET', path: '/api/telemetry/v1/realtime-variables', headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...(collection ? { 'x-mlc-refresh-request-id': collection.requestId, 'x-mlc-refresh-device-id': collection.deviceId, 'x-mlc-refresh-completed-at': collection.completedAt } : {}) } }, (response) => readResponse(response).then((value) => finish(resolve, value), (error) => finish(reject, error))) } catch { reject(unavailable('transport')); return }
        const timer = setTimeout(() => { try { req.destroy?.() } catch {} ; finish(reject, unavailable('timeout')) }, timeoutMs)
        req.once('error', () => finish(reject, unavailable('transport')))
        req.end()
      })
    },
  })
}

export { NAMESPACE as MLC_EVENTS_NAMESPACE }
