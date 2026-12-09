import https from 'node:https'

const MAX_RESPONSE_BYTES = 64 * 1024
const TOKEN = /^[A-Za-z0-9_-]{43,128}$/
const CSR = /^-----BEGIN CERTIFICATE REQUEST-----\n[\s\S]+\n-----END CERTIFICATE REQUEST-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/

function unavailable(enrollmentFailure) {
  const error = new Error('Transport d’enrôlement mlc-agent indisponible.')
  error.code = 'MLC_AGENT_ENROLLMENT_UNAVAILABLE'
  if (enrollmentFailure) error.enrollmentFailure = Object.freeze(enrollmentFailure)
  return error
}

function requestFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  return { category: /(?:TLS|SSL|CERT|VERIFY|SELF_SIGNED)/.test(code) ? 'tls' : 'transport' }
}

function enrollmentRequest({ bootstrap, csrPem }) {
  if (!bootstrap || typeof bootstrap !== 'object' || !TOKEN.test(bootstrap.token)
    || !bootstrap.central || typeof bootstrap.central.baseUrl !== 'string'
    || !bootstrap.enrollmentCa || !CERTIFICATE.test(bootstrap.enrollmentCa.certificatePem)
    || !CSR.test(csrPem)) throw unavailable()

  let url
  try {
    url = new URL('/api/agent/v1/enroll', bootstrap.central.baseUrl)
  } catch {
    throw unavailable()
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) throw unavailable()

  // Le canal reboot suit l'enrôlement : c'est le seul moment où Centrale reçoit
  // le jeton ServerCOM. Absent, la requête reste identique à l'existant.
  let reboot
  if (bootstrap.reboot !== undefined) {
    const candidate = bootstrap.reboot
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      || Object.keys(candidate).sort().join(',') !== 'baseUrl,token'
      || typeof candidate.token !== 'string' || !/^[a-f0-9]{64}$/.test(candidate.token)
      || typeof candidate.baseUrl !== 'string'
      || !/^http:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(candidate.baseUrl)) throw unavailable()
    reboot = { baseUrl: candidate.baseUrl, token: candidate.token }
  }

  return Object.freeze({
    url,
    body: JSON.stringify(reboot ? { token: bootstrap.token, csrPem, reboot } : { token: bootstrap.token, csrPem }),
    caCertificatePem: bootstrap.enrollmentCa.certificatePem,
  })
}

function jsonResponse(response) {
  return new Promise((resolve, reject) => {
    if (!response || response.statusCode !== 201 || typeof response.on !== 'function') {
      const httpStatus = response?.statusCode
      reject(unavailable(Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599
        ? { category: 'http_status', httpStatus }
        : { category: 'validation' }))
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
      if (size > MAX_RESPONSE_BYTES) {
        reject(unavailable())
        return
      }
      chunks.push(chunk)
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

export function createEnrollmentTransport({ request = https.request } = {}) {
  if (typeof request !== 'function') throw unavailable()

  return Object.freeze({
    async enroll(input = {}) {
      const { url, body, caCertificatePem } = enrollmentRequest(input)
      try {
        return await new Promise((resolve, reject) => {
          const clientRequest = request({
            protocol: 'https:',
            hostname: url.hostname,
            port: url.port || undefined,
            servername: url.hostname,
            method: 'POST',
            path: url.pathname,
            ca: caCertificatePem,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.3',
            headers: {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body),
            },
          }, (response) => {
            jsonResponse(response).then(resolve, reject)
          })
          if (!clientRequest || typeof clientRequest.once !== 'function' || typeof clientRequest.write !== 'function' || typeof clientRequest.end !== 'function') {
            reject(unavailable())
            return
          }
          clientRequest.once('error', (error) => reject(unavailable(requestFailure(error))))
          clientRequest.write(body)
          clientRequest.end()
        })
      } catch (error) {
        if (error?.code === 'MLC_AGENT_ENROLLMENT_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
  })
}
