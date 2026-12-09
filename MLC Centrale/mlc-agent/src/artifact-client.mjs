import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import https from 'node:https'
import path from 'node:path'
import { loadMtlsIdentity } from './mtls-identity-client.mjs'

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256_HEX = /^[a-f0-9]{64}$/i

function unavailable() {
  const error = new Error('Artefact mlc-agent indisponible.')
  error.code = 'MLC_AGENT_ARTIFACT_UNAVAILABLE'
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

function declaredLength(response) {
  const raw = response.headers?.['content-length']
  if (typeof raw !== 'string' || !/^\d{1,12}$/.test(raw)) throw unavailable()
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) throw unavailable()
  return value
}

export function createAgentArtifactClient({
  loadIdentity = loadMtlsIdentity,
  request = https.request,
  filesystem = fs,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
} = {}) {
  if (typeof loadIdentity !== 'function' || typeof request !== 'function'
    || !filesystem || typeof filesystem.stat !== 'function' || typeof filesystem.writeFile !== 'function'
    || typeof filesystem.rename !== 'function' || typeof filesystem.rm !== 'function'
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000
    || !Number.isInteger(maxBytes) || maxBytes < 1) throw unavailable()

  const fetchArtifact = ({ url, identity, operationId }) => new Promise((resolve, reject) => {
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
      method: 'GET',
      path: `/api/agent/v1/mtls/operations/${operationId}/artifact`,
      ca: identity.caCertificatePem,
      cert: identity.clientCertificatePem,
      key: identity.privateKeyPem,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.3',
      headers: { accept: 'application/octet-stream' },
    }, (response) => {
      try {
        if (!response || response.statusCode !== 200 || typeof response.on !== 'function') throw unavailable()
        const contentType = response.headers?.['content-type']
        if (typeof contentType !== 'string' || !/^application\/octet-stream(?:;|$)/i.test(contentType)) throw unavailable()
        const declaredSha256 = response.headers?.['x-mlc-artifact-sha256']
        if (typeof declaredSha256 !== 'string' || !SHA256_HEX.test(declaredSha256)) throw unavailable()
        const byteSize = declaredLength(response)
        if (byteSize > maxBytes) throw unavailable()

        const chunks = []
        let received = 0
        response.on('data', (chunk) => {
          received += chunk.length
          if (received > byteSize || received > maxBytes) {
            finish(reject, unavailable())
            return
          }
          chunks.push(chunk)
        })
        response.once('error', () => finish(reject, unavailable()))
        response.once('end', () => {
          if (settled) return
          const body = Buffer.concat(chunks)
          if (body.length !== byteSize) {
            finish(reject, unavailable())
            return
          }
          const actualSha256 = createHash('sha256').update(body).digest('hex')
          if (actualSha256 !== declaredSha256.toLowerCase()) {
            finish(reject, unavailable())
            return
          }
          finish(resolve, Object.freeze({ body, sha256: actualSha256, byteSize }))
        })
      } catch (error) {
        finish(reject, error?.code === 'MLC_AGENT_ARTIFACT_UNAVAILABLE' ? error : unavailable())
      }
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
    clientRequest.end()
  })

  return Object.freeze({
    async download({ configuration, operationId, stagingDirectory } = {}) {
      const artifactPath = (() => {
        try {
          const url = centralUrl(configuration)
          const id = requireOperationId(operationId)
          if (typeof stagingDirectory !== 'string' || !path.isAbsolute(stagingDirectory)) throw unavailable()
          return { url, id }
        } catch (error) {
          throw error?.code === 'MLC_AGENT_ARTIFACT_UNAVAILABLE' ? error : unavailable()
        }
      })()

      const directory = await filesystem.stat(stagingDirectory).catch(() => {
        throw unavailable()
      })
      if (!directory.isDirectory()) throw unavailable()

      const identity = requireIdentity(loadIdentity())
      const partialPath = path.join(stagingDirectory, `artifact-${artifactPath.id}.partial`)
      const finalPath = path.join(stagingDirectory, `artifact-${artifactPath.id}`)
      try {
        const fetched = await fetchArtifact({
          url: artifactPath.url,
          identity,
          operationId: artifactPath.id,
        })
        await filesystem.writeFile(partialPath, fetched.body, { mode: 0o600, flag: 'wx' })
        await filesystem.rename(partialPath, finalPath)
        return Object.freeze({
          sha256: fetched.sha256,
          byteSize: fetched.byteSize,
          artifactPath: finalPath,
        })
      } catch (error) {
        await filesystem.rm(partialPath, { force: true }).catch(() => {})
        throw error?.code === 'MLC_AGENT_ARTIFACT_UNAVAILABLE' ? error : unavailable()
      }
    },
  })
}
