import fs from 'node:fs'
import http from 'node:http'
import { createHash } from 'node:crypto'

const TOKEN = /^[a-f0-9]{64}$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const VERSION = /^[\x20-\x7e]{1,128}$/
const TOKEN_PATH = '/etc/mlc-agent/realtime-variables-token'
const NAMESPACE = '7c58b6c3-8b7d-5d43-b782-2a0d0a2848ba'

function unavailable(category = 'unavailable') {
  const error = new Error('MLC_AGENT_REALTIME_VARIABLES_UNAVAILABLE')
  error.code = 'MLC_AGENT_REALTIME_VARIABLES_UNAVAILABLE'
  error.category = category
  return error
}

function validInstant(value) {
  return typeof value === 'string' && ISO_UTC.test(value) && !Number.isNaN(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value
}

export function projectRealtimeVariables(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.formatVersion !== 1 || !validInstant(value.collectedAt)
    || !value.variables || typeof value.variables !== 'object' || Array.isArray(value.variables) || !validInstant(value.variables.systemBootedAt)) throw unavailable('validation')
  const variables = { systemBootedAt: value.variables.systemBootedAt }
  if (typeof value.variables['companion.version'] === 'string' && VERSION.test(value.variables['companion.version'])) variables['companion.version'] = value.variables['companion.version']
  const result = Object.freeze({ formatVersion: 1, collectedAt: value.collectedAt, variables: Object.freeze(variables) })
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
    if (!response || response.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(response.headers?.['content-type'] || '')) return reject(unavailable('http_status'))
    const parts = []; let size = 0
    response.on('data', (part) => { size += part.length; if (size > 2 * 1024) reject(unavailable('validation')); else parts.push(part) })
    response.once('error', () => reject(unavailable('transport')))
    response.once('end', () => { try { resolve(projectRealtimeVariables(JSON.parse(Buffer.concat(parts).toString('utf8')))) } catch (error) { reject(error?.code ? error : unavailable('validation')) } })
  })
}

export function createRealtimeVariablesPuller({ readFile = fs.readFileSync, request = http.request, tokenPath = TOKEN_PATH, timeoutMs = 5000 } = {}) {
  if (typeof readFile !== 'function' || typeof request !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw unavailable()
  return Object.freeze({
    async pull() {
      let token
      try { token = readFile(tokenPath, 'utf8').trim() } catch { throw unavailable('auth') }
      if (!TOKEN.test(token)) throw unavailable('auth')
      return new Promise((resolve, reject) => {
        let settled = false
        const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value) } }
        let req
        try { req = request({ protocol: 'http:', hostname: '127.0.0.1', port: 3000, method: 'GET', path: '/api/telemetry/v1/realtime-variables', headers: { accept: 'application/json', authorization: `Bearer ${token}` } }, (response) => readResponse(response).then((value) => finish(resolve, value), (error) => finish(reject, error))) } catch { reject(unavailable('transport')); return }
        const timer = setTimeout(() => { try { req.destroy?.() } catch {} ; finish(reject, unavailable('timeout')) }, timeoutMs)
        req.once('error', () => finish(reject, unavailable('transport')))
        req.end()
      })
    },
  })
}

export { NAMESPACE as MLC_EVENTS_NAMESPACE }
