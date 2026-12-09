import * as fs from 'node:fs/promises'
import path from 'node:path'
import tls from 'node:tls'

const IDENTITY_DIRECTORY = '/var/lib/mlc-agent/identity'
const FILES = Object.freeze([
  ['private-key.pem', 'privateKeyPem'],
  ['client-certificate.pem', 'clientCertificatePem'],
  ['ca-certificate.pem', 'caCertificatePem'],
])
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/

function unavailable() {
  const error = new Error('Rotation d’identité mlc-agent indisponible.')
  error.code = 'MLC_AGENT_IDENTITY_ROTATION_UNAVAILABLE'
  return error
}

function requireIdentity(identity) {
  if (!identity || typeof identity !== 'object'
    || typeof identity.privateKeyPem !== 'string' || !PRIVATE_KEY.test(identity.privateKeyPem)
    || typeof identity.clientCertificatePem !== 'string' || !CERTIFICATE.test(identity.clientCertificatePem)
    || typeof identity.caCertificatePem !== 'string' || !CERTIFICATE.test(identity.caCertificatePem)) throw unavailable()
  return identity
}

function defaultVerifyIdentity(identity) {
  tls.createSecureContext({
    key: identity.privateKeyPem,
    cert: identity.clientCertificatePem,
    ca: identity.caCertificatePem,
  })
}

export async function rotateIdentity({
  filesystem = fs,
  identityDirectory = IDENTITY_DIRECTORY,
  createId,
  identity,
  verifyIdentity = defaultVerifyIdentity,
} = {}) {
  if (!filesystem || typeof filesystem.mkdir !== 'function' || typeof filesystem.writeFile !== 'function'
    || typeof filesystem.rename !== 'function' || typeof filesystem.readFile !== 'function'
    || typeof filesystem.rm !== 'function'
    || typeof identityDirectory !== 'string' || identityDirectory !== IDENTITY_DIRECTORY
    || typeof createId !== 'function' || typeof verifyIdentity !== 'function') throw unavailable()

  const normalized = requireIdentity(identity)
  const stageId = createId()
  if (typeof stageId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(stageId)) throw unavailable()

  try {
    verifyIdentity(normalized)
  } catch {
    throw unavailable()
  }

  const stagingDirectory = `${identityDirectory}.staging-${stageId}`
  const previousDirectory = `${identityDirectory}.previous-${stageId}`
  let previousMoved = false
  let published = false

  try {
    await filesystem.mkdir(stagingDirectory, { mode: 0o700 })
    for (const [name, field] of FILES) {
      await filesystem.writeFile(path.posix.join(stagingDirectory, name), normalized[field], {
        encoding: 'utf8', mode: 0o600, flag: 'wx',
      })
    }

    await filesystem.rename(identityDirectory, previousDirectory)
    previousMoved = true

    await filesystem.rename(stagingDirectory, identityDirectory)
    published = true

    for (const [name, field] of FILES) {
      const contents = await filesystem.readFile(path.posix.join(identityDirectory, name), 'utf8')
      if (contents !== normalized[field]) throw unavailable()
    }
    verifyIdentity(normalized)

    return Object.freeze({ identityDirectory, previousDirectory })
  } catch {
    if (published) {
      await filesystem.rename(identityDirectory, stagingDirectory).catch(() => {})
    }
    if (previousMoved) {
      await filesystem.rename(previousDirectory, identityDirectory).catch(() => {})
    }
    await filesystem.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {})
    throw unavailable()
  }
}
