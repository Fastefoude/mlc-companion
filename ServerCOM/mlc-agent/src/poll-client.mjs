import https from 'node:https'
import { loadMtlsIdentity } from './mtls-identity-client.mjs'

const MAX_RESPONSE_BYTES = 16 * 1024
const DEFAULT_TIMEOUT_MS = 10_000
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SLUG = /^[a-z][a-z0-9-]{0,63}$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/
const NONCE = /^[A-Za-z0-9_-]{16,160}$/

function unavailable() {
  const error = new Error('Poll mlc-agent indisponible.')
  error.code = 'MLC_AGENT_POLL_UNAVAILABLE'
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

function validRebootPayload(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'deviceId,executionNonce,expiresAt,intentId,targetDigest') return null
  if (typeof value.intentId !== 'string' || !UUID.test(value.intentId)
    || typeof value.deviceId !== 'string' || !UUID.test(value.deviceId)
    || typeof value.executionNonce !== 'string' || !NONCE.test(value.executionNonce)
    || typeof value.expiresAt !== 'string' || !ISO_UTC.test(value.expiresAt) || Number.isNaN(Date.parse(value.expiresAt))
    || typeof value.targetDigest !== 'string' || !DIGEST.test(value.targetDigest)) return null
  return Object.freeze({
    intentId: value.intentId,
    deviceId: value.deviceId,
    executionNonce: value.executionNonce,
    expiresAt: value.expiresAt,
    targetDigest: value.targetDigest,
  })
}

function validRefreshPayload(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'deviceId,expiresAt,requestId' || !UUID.test(value.requestId) || !UUID.test(value.deviceId) || !ISO_UTC.test(value.expiresAt) || Number.isNaN(Date.parse(value.expiresAt))) return null
  return Object.freeze({ requestId: value.requestId, deviceId: value.deviceId, expiresAt: value.expiresAt })
}

function validTask(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  // La voie reboot emprunte le même poll mTLS : sans cette branche, une
  // intention reboot livrée par Centrale serait rejetée par le transport avant
  // toute validation locale de cible.
  const isReboot = value.action === 'reboot'
  const isRefresh = value.action === 'refresh-daily-variables'
  if (Object.keys(value).sort().join(',') !== (isReboot ? 'action,adapter,lease,operationId,reboot' : isRefresh ? 'action,adapter,lease,operationId,refresh' : 'action,adapter,lease,operationId')) return null
  if (typeof value.operationId !== 'string' || !UUID.test(value.operationId)) return null
  if (typeof value.adapter !== 'string' || !SLUG.test(value.adapter)) return null
  if (typeof value.action !== 'string' || !SLUG.test(value.action)) return null
  if (!value.lease || typeof value.lease !== 'object' || Array.isArray(value.lease)
    || Object.keys(value.lease).join(',') !== 'expiresAt') return null
  if (typeof value.lease.expiresAt !== 'string' || !ISO_UTC.test(value.lease.expiresAt)
    || Number.isNaN(Date.parse(value.lease.expiresAt))) return null
  if (isRefresh) {
    const refresh = validRefreshPayload(value.refresh)
    if (!refresh) return null
    return Object.freeze({ operationId: value.operationId, lease: Object.freeze({ expiresAt: value.lease.expiresAt }), adapter: value.adapter, action: value.action, refresh })
  }
  if (!isReboot) {
    return Object.freeze({
      operationId: value.operationId,
      lease: Object.freeze({ expiresAt: value.lease.expiresAt }),
      adapter: value.adapter,
      action: value.action,
    })
  }
  const reboot = validRebootPayload(value.reboot)
  if (!reboot) return null
  return Object.freeze({
    operationId: value.operationId,
    lease: Object.freeze({ expiresAt: value.lease.expiresAt }),
    adapter: value.adapter,
    action: value.action,
    reboot,
  })
}

function parsePollResponse(response) {
  return new Promise((resolve, reject) => {
    if (!response || typeof response.on !== 'function') {
      reject(unavailable())
      return
    }
    const { statusCode } = response
    if (statusCode !== 200 && statusCode !== 204) {
      reject(unavailable())
      return
    }
    if (statusCode === 200) {
      const contentType = response.headers?.['content-type']
      if (typeof contentType !== 'string' || !/^application\/json(?:;|$)/i.test(contentType)) {
        reject(unavailable())
        return
      }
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
      const text = Buffer.concat(chunks).toString('utf8')
      if (statusCode === 204) {
        if (text.length !== 0) {
          reject(unavailable())
          return
        }
        resolve(Object.freeze({ task: null }))
        return
      }
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        reject(unavailable())
        return
      }
      const task = validTask(parsed)
      if (!task) {
        reject(unavailable())
        return
      }
      resolve(Object.freeze({ task }))
    })
  })
}

export function createAgentPollClient({
  loadIdentity = loadMtlsIdentity,
  request = https.request,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof loadIdentity !== 'function' || typeof request !== 'function'
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw unavailable()

  return Object.freeze({
    async poll({ configuration } = {}) {
      try {
        const url = centralUrl(configuration)
        const identity = requireIdentity(loadIdentity())
        return await new Promise((resolve, reject) => {
          let settled = false
          let timer = null
          const finish = (callback, value) => {
            if (settled) return
            settled = true
            if (timer) clearTimeout(timer)
            callback(value)
          }
          const clientRequest = request({
            protocol: 'https:',
            hostname: url.hostname,
            port: url.port || undefined,
            servername: url.hostname,
            method: 'POST',
            path: '/api/agent/v1/mtls/poll',
            ca: identity.caCertificatePem,
            cert: identity.clientCertificatePem,
            key: identity.privateKeyPem,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.3',
            headers: { accept: 'application/json', 'content-length': 0 },
          }, (response) => {
            parsePollResponse(response).then(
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
              // le détail technique reste interne
            }
            finish(reject, unavailable())
          }, timeoutMs)
          timer.unref?.()
          clientRequest.once('error', () => finish(reject, unavailable()))
          clientRequest.end()
        })
      } catch (error) {
        if (error?.code === 'MLC_AGENT_POLL_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
  })
}
