import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'

const IDENTITY_DIRECTORY = '/var/lib/mlc-agent/identity'
const DIRECTORY_MODE = 0o700
const FILE_MODE = 0o600
const MAX_RESPONSE_BYTES = 16 * 1024
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const PUBLIC_ID = /^[\x21-\x7e]{1,128}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function unavailable() {
  const error = new Error('Identité mTLS mlc-agent indisponible.')
  error.code = 'MLC_AGENT_MTLS_IDENTITY_UNAVAILABLE'
  return error
}

function expectedId(value, resolver) {
  if (Number.isInteger(value) && value >= 0) return value
  if (typeof resolver === 'function') return resolver()
  throw unavailable()
}

function readRegularFile({ filesystem, filename, expectedUserId, expectedGroupId }) {
  const metadata = filesystem.lstatSync(filename)
  if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o777) !== FILE_MODE
    || metadata.uid !== expectedUserId || metadata.gid !== expectedGroupId) throw unavailable()
  return filesystem.readFileSync(filename, 'utf8')
}

function normalizeConfiguration(configuration) {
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

function parseIdentityResponse(response) {
  return new Promise((resolve, reject) => {
    if (!response || response.statusCode !== 200 || typeof response.on !== 'function'
      || typeof response.headers?.['content-type'] !== 'string'
      || !/^application\/json(?:;|$)/i.test(response.headers['content-type'])) {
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
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!value || typeof value !== 'object' || Array.isArray(value)
          || Object.keys(value).sort().join(',') !== 'deviceId,devicePublicId'
          || typeof value.deviceId !== 'string' || !UUID.test(value.deviceId)
          || typeof value.devicePublicId !== 'string' || !PUBLIC_ID.test(value.devicePublicId)) throw unavailable()
        resolve(Object.freeze({ deviceId: value.deviceId, devicePublicId: value.devicePublicId }))
      } catch {
        reject(unavailable())
      }
    })
  })
}

export function loadMtlsIdentity({
  filesystem = fs,
  identityDirectory = IDENTITY_DIRECTORY,
  expectedUserId,
  expectedGroupId,
} = {}) {
  try {
    if (!filesystem || typeof filesystem.lstatSync !== 'function' || typeof filesystem.readFileSync !== 'function'
      || identityDirectory !== IDENTITY_DIRECTORY) throw unavailable()
    const userId = expectedId(expectedUserId, process.getuid)
    const groupId = expectedId(expectedGroupId, process.getgid)
    const directory = filesystem.lstatSync(identityDirectory)
    if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o777) !== DIRECTORY_MODE
      || directory.uid !== userId || directory.gid !== groupId) throw unavailable()
    const privateKeyPem = readRegularFile({ filesystem, filename: path.posix.join(identityDirectory, 'private-key.pem'), expectedUserId: userId, expectedGroupId: groupId })
    const clientCertificatePem = readRegularFile({ filesystem, filename: path.posix.join(identityDirectory, 'client-certificate.pem'), expectedUserId: userId, expectedGroupId: groupId })
    const caCertificatePem = readRegularFile({ filesystem, filename: path.posix.join(identityDirectory, 'ca-certificate.pem'), expectedUserId: userId, expectedGroupId: groupId })
    if (!PRIVATE_KEY.test(privateKeyPem) || !CERTIFICATE.test(clientCertificatePem) || !CERTIFICATE.test(caCertificatePem)) throw unavailable()
    return Object.freeze({ privateKeyPem, clientCertificatePem, caCertificatePem })
  } catch (error) {
    if (error?.code === 'MLC_AGENT_MTLS_IDENTITY_UNAVAILABLE') throw error
    throw unavailable()
  }
}

export function createMtlsIdentityClient({
  loadIdentity = loadMtlsIdentity,
  request = https.request,
} = {}) {
  if (typeof loadIdentity !== 'function' || typeof request !== 'function') throw unavailable()
  return Object.freeze({
    async getIdentity({ configuration } = {}) {
      try {
        const url = normalizeConfiguration(configuration)
        const identity = loadIdentity()
        return await new Promise((resolve, reject) => {
          const clientRequest = request({
            protocol: 'https:',
            hostname: url.hostname,
            port: url.port || undefined,
            servername: url.hostname,
            method: 'GET',
            path: '/api/agent/v1/mtls/identity',
            ca: identity.caCertificatePem,
            cert: identity.clientCertificatePem,
            key: identity.privateKeyPem,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.3',
            headers: { accept: 'application/json' },
          }, (response) => parseIdentityResponse(response).then(resolve, reject))
          if (!clientRequest || typeof clientRequest.once !== 'function' || typeof clientRequest.end !== 'function') {
            reject(unavailable())
            return
          }
          clientRequest.once('error', () => reject(unavailable()))
          clientRequest.end()
        })
      } catch (error) {
        if (error?.code === 'MLC_AGENT_MTLS_IDENTITY_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
  })
}
