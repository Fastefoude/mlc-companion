import https from 'node:https'
import { loadMtlsIdentity } from './mtls-identity-client.mjs'

const MAX_RESPONSE_BYTES = 16 * 1024
const DEFAULT_TIMEOUT_MS = 10_000
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SLUG = /^[a-z][a-z0-9-]{0,63}$/
const CODE = /^[a-z][a-z0-9.-]{0,95}$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

function unavailable() {
  const error = new Error('Opération mlc-agent indisponible.')
  error.code = 'MLC_AGENT_OPERATION_UNAVAILABLE'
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

function requireOperationId(operationId) {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) throw unavailable()
  return operationId
}

function requireIdentity(identity) {
  if (!identity || typeof identity !== 'object'
    || typeof identity.privateKeyPem !== 'string' || !PRIVATE_KEY.test(identity.privateKeyPem)
    || typeof identity.clientCertificatePem !== 'string' || !CERTIFICATE.test(identity.clientCertificatePem)
    || typeof identity.caCertificatePem !== 'string' || !CERTIFICATE.test(identity.caCertificatePem)) throw unavailable()
  return identity
}

function normalizeEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw unavailable()
  if (typeof event.phase !== 'string' || !SLUG.test(event.phase)) throw unavailable()
  if (!Number.isInteger(event.percent) || event.percent < 0 || event.percent > 100) throw unavailable()
  if (typeof event.code !== 'string' || !CODE.test(event.code)) throw unavailable()
  if (typeof event.message !== 'string' || event.message.length < 1 || event.message.length > 512) throw unavailable()
  if (typeof event.observedVersion !== 'string'
    || event.observedVersion.length < 1 || event.observedVersion.length > 160) throw unavailable()
  return Object.freeze({
    phase: event.phase,
    percent: event.percent,
    code: event.code,
    message: event.message,
    observedVersion: event.observedVersion,
  })
}

function readJson(response, expectedStatus) {
  return new Promise((resolve, reject) => {
    if (!response || response.statusCode !== expectedStatus || typeof response.on !== 'function') {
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
    response.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_RESPONSE_BYTES) reject(unavailable())
      else chunks.push(chunk)
    })
    response.once('error', () => reject(unavailable()))
    response.once('end', () => {
      if (size > MAX_RESPONSE_BYTES) return
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw unavailable()
        resolve(parsed)
      } catch {
        reject(unavailable())
      }
    })
  })
}

function normalizeLease(value, operationId) {
  if (Object.keys(value).sort().join(',') !== 'lease,operationId'
    || value.operationId !== operationId
    || !value.lease || typeof value.lease !== 'object' || Array.isArray(value.lease)
    || Object.keys(value.lease).join(',') !== 'expiresAt'
    || typeof value.lease.expiresAt !== 'string' || !ISO_UTC.test(value.lease.expiresAt)
    || Number.isNaN(Date.parse(value.lease.expiresAt))) throw unavailable()
  return Object.freeze({ operationId, lease: Object.freeze({ expiresAt: value.lease.expiresAt }) })
}

function normalizeReportedEvent(value, operationId) {
  if (Object.keys(value).sort().join(',') !== 'code,operationId,percent,phase'
    || value.operationId !== operationId) throw unavailable()
  const { code, percent, phase } = value
  if (typeof phase !== 'string' || !SLUG.test(phase)
    || !Number.isInteger(percent) || percent < 0 || percent > 100
    || typeof code !== 'string' || !CODE.test(code)) throw unavailable()
  return Object.freeze({ operationId, phase, percent, code })
}

export function createAgentOperationClient({
  loadIdentity = loadMtlsIdentity,
  request = https.request,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof loadIdentity !== 'function' || typeof request !== 'function'
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw unavailable()

  const send = async ({ url, identity, path, status, body, serialize }) => {
    return await new Promise((resolve, reject) => {
      let settled = false
      let timer = null
      const finish = (callback, value) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        callback(value)
      }
      const payload = body === undefined ? null : serialize(body)
      const headers = payload === null
        ? { accept: 'application/json', 'content-length': 0 }
        : {
          accept: 'application/json',
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        }
      const clientRequest = request({
        protocol: 'https:',
        hostname: url.hostname,
        port: url.port || undefined,
        servername: url.hostname,
        method: 'POST',
        path,
        ca: identity.caCertificatePem,
        cert: identity.clientCertificatePem,
        key: identity.privateKeyPem,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.3',
        headers,
      }, (response) => {
        readJson(response, status).then(
          (value) => finish(resolve, value),
          (error) => finish(reject, error),
        )
      })
      if (!clientRequest || typeof clientRequest.once !== 'function' || typeof clientRequest.end !== 'function') {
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
      if (payload !== null) clientRequest.write(payload)
      clientRequest.end()
    })
  }

  const run = async (work) => {
    try {
      return await work()
    } catch (error) {
      if (error?.code === 'MLC_AGENT_OPERATION_UNAVAILABLE') throw error
      throw unavailable()
    }
  }

  return Object.freeze({
    async renewLease({ configuration, operationId } = {}) {
      return await run(async () => {
        const url = centralUrl(configuration)
        const id = requireOperationId(operationId)
        const identity = requireIdentity(loadIdentity())
        const value = await send({
          url,
          identity,
          path: `/api/agent/v1/mtls/operations/${id}/lease`,
          status: 200,
          body: {},
          serialize: () => '{}',
        })
        return normalizeLease(value, id)
      })
    },
    async reportEvent({ configuration, operationId, event } = {}) {
      return await run(async () => {
        const url = centralUrl(configuration)
        const id = requireOperationId(operationId)
        const normalized = normalizeEvent(event)
        const identity = requireIdentity(loadIdentity())
        const value = await send({
          url,
          identity,
          path: `/api/agent/v1/mtls/operations/${id}/events`,
          status: 202,
          body: normalized,
          serialize: (payload) => JSON.stringify(payload),
        })
        return normalizeReportedEvent(value, id)
      })
    },
    async reportRebootUnknown({ configuration, operationId } = {}) {
      return await run(async () => {
        const url = centralUrl(configuration)
        const id = requireOperationId(operationId)
        const identity = requireIdentity(loadIdentity())
        const value = await send({ url, identity, path: '/api/agent/v1/mtls/reboot-unknown', status: 202, body: { operationId: id }, serialize: (payload) => JSON.stringify(payload) })
        if (!value || typeof value !== 'object' || Array.isArray(value) || value.operationId !== id || value.state !== 'execution-unknown') throw unavailable()
        return Object.freeze({ operationId: id, state: 'execution-unknown' })
      })
    },
    async reportRebootDispatched({ configuration, operationId } = {}) {
      return await run(async () => {
        const url = centralUrl(configuration)
        const id = requireOperationId(operationId)
        const identity = requireIdentity(loadIdentity())
        const value = await send({ url, identity, path: '/api/agent/v1/mtls/reboot-dispatch', status: 202, body: { operationId: id }, serialize: (payload) => JSON.stringify(payload) })
        if (!value || typeof value !== 'object' || Array.isArray(value) || value.operationId !== id || value.state !== 'dispatched') throw unavailable()
        return Object.freeze({ operationId: id, state: 'dispatched' })
      })
    },
  })
}
