import { X509Certificate } from 'node:crypto'
import https from 'node:https'
import { createEnrollmentCsr } from './identity.mjs'
import { verifyIssuedIdentity } from './enrollment-verifier.mjs'
import { loadMtlsIdentity } from './mtls-identity-client.mjs'

const MAX_RESPONSE_BYTES = 16 * 1024
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_RENEW_BEFORE_DAYS = 30
const DAY = 24 * 60 * 60 * 1_000
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const CSR = /^-----BEGIN CERTIFICATE REQUEST-----\n[\s\S]+\n-----END CERTIFICATE REQUEST-----\n?$/

function unavailable() {
  const error = new Error('Renouvellement mlc-agent indisponible.')
  error.code = 'MLC_AGENT_RENEWAL_UNAVAILABLE'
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

export function needsRenewal({ certificatePem, renewBeforeDays = DEFAULT_RENEW_BEFORE_DAYS, now = () => new Date() } = {}) {
  if (typeof certificatePem !== 'string' || !CERTIFICATE.test(certificatePem)) throw unavailable()
  if (!Number.isInteger(renewBeforeDays) || renewBeforeDays < 1 || renewBeforeDays > 365) throw unavailable()
  const current = now()
  if (!(current instanceof Date) || Number.isNaN(current.getTime())) throw unavailable()

  let certificate
  try {
    certificate = new X509Certificate(certificatePem)
  } catch {
    throw unavailable()
  }
  const notAfter = Date.parse(certificate.validTo)
  if (Number.isNaN(notAfter)) throw unavailable()
  return notAfter - current.getTime() <= renewBeforeDays * DAY
}

export function createCertificateRenewalClient({
  loadIdentity = loadMtlsIdentity,
  createCsr = createEnrollmentCsr,
  request = https.request,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  renewBeforeDays = DEFAULT_RENEW_BEFORE_DAYS,
  now = () => new Date(),
} = {}) {
  if (typeof loadIdentity !== 'function' || typeof createCsr !== 'function' || typeof request !== 'function'
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000
    || typeof now !== 'function') throw unavailable()

  const requestRenewal = ({ url, identity, csrPem }) => new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      callback(value)
    }
    const body = JSON.stringify({ csrPem })
    const clientRequest = request({
      protocol: 'https:',
      hostname: url.hostname,
      port: url.port || undefined,
      servername: url.hostname,
      method: 'POST',
      path: '/api/agent/v1/certificates/renew',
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
    }, (response) => {
      try {
        if (!response || response.statusCode !== 201 || typeof response.on !== 'function') throw unavailable()
        const contentType = response.headers?.['content-type']
        if (typeof contentType !== 'string' || !/^application\/json(?:;|$)/i.test(contentType)) throw unavailable()
        const chunks = []
        let size = 0
        response.on('data', (chunk) => {
          size += chunk.length
          if (size > MAX_RESPONSE_BYTES) finish(reject, unavailable())
          else chunks.push(chunk)
        })
        response.once('error', () => finish(reject, unavailable()))
        response.once('end', () => {
          if (settled) return
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw unavailable()
            finish(resolve, parsed)
          } catch {
            finish(reject, unavailable())
          }
        })
      } catch (error) {
        finish(reject, error?.code === 'MLC_AGENT_RENEWAL_UNAVAILABLE' ? error : unavailable())
      }
    })
    if (!clientRequest || typeof clientRequest.once !== 'function' || typeof clientRequest.write !== 'function'
      || typeof clientRequest.end !== 'function') {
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
    clientRequest.write(body)
    clientRequest.end()
  })

  const renew = async ({ configuration } = {}) => {
    try {
      const url = centralUrl(configuration)
      const identity = requireIdentity(loadIdentity())
      const generated = await createCsr()
      if (!generated || typeof generated.csrPem !== 'string' || !CSR.test(generated.csrPem)
        || typeof generated.privateKeyPem !== 'string' || !PRIVATE_KEY.test(generated.privateKeyPem)) throw unavailable()

      const issued = await requestRenewal({ url, identity, csrPem: generated.csrPem })
      const verified = await verifyIssuedIdentity({
        bootstrap: { enrollmentCa: { certificatePem: identity.caCertificatePem } },
        generated,
        issued,
      })
      return Object.freeze({
        renewed: true,
        identity: Object.freeze({
          privateKeyPem: verified.privateKeyPem,
          clientCertificatePem: verified.certificatePem,
          caCertificatePem: verified.caCertificatePem,
        }),
      })
    } catch (error) {
      if (error?.code === 'MLC_AGENT_RENEWAL_UNAVAILABLE') throw error
      throw unavailable()
    }
  }

  return Object.freeze({
    renew,
    async renewIfNeeded({ configuration } = {}) {
      const identity = requireIdentity(loadIdentity())
      const due = needsRenewal({
        certificatePem: identity.clientCertificatePem,
        renewBeforeDays,
        now,
      })
      if (!due) return Object.freeze({ renewed: false })
      return await renew({ configuration })
    },
  })
}
