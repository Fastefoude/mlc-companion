import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'

const POSIX = path.posix

const IDENTITY_DIRECTORY = '/var/lib/mlc-agent/identity'
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/

function unavailable() {
  const error = new Error('Identité mlc-agent indisponible.')
  error.code = 'MLC_AGENT_IDENTITY_UNAVAILABLE'
  return error
}

function requireIdentity(identity) {
  if (!identity || typeof identity !== 'object'
    || !PRIVATE_KEY.test(identity.privateKeyPem)
    || !CERTIFICATE.test(identity.certificatePem)
    || !CERTIFICATE.test(identity.caCertificatePem)) throw unavailable()
}

export async function persistEnrolledIdentity({
  filesystem = fs,
  identityDirectory = IDENTITY_DIRECTORY,
  createId = randomUUID,
  identity,
} = {}) {
  if (!filesystem || typeof filesystem.mkdir !== 'function' || typeof filesystem.writeFile !== 'function'
    || typeof filesystem.rename !== 'function' || typeof filesystem.rm !== 'function'
    || typeof identityDirectory !== 'string' || !POSIX.isAbsolute(identityDirectory)
    || typeof createId !== 'function') throw unavailable()
  requireIdentity(identity)

  const stageId = createId()
  if (typeof stageId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(stageId)) throw unavailable()
  const stagingDirectory = `${identityDirectory}.staging-${stageId}`
  try {
    await filesystem.mkdir(stagingDirectory, { mode: 0o700 })
    await filesystem.writeFile(POSIX.join(stagingDirectory, 'private-key.pem'), identity.privateKeyPem, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await filesystem.writeFile(POSIX.join(stagingDirectory, 'client-certificate.pem'), identity.certificatePem, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await filesystem.writeFile(POSIX.join(stagingDirectory, 'ca-certificate.pem'), identity.caCertificatePem, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await filesystem.rename(stagingDirectory, identityDirectory)
    return Object.freeze({ identityDirectory })
  } catch {
    await filesystem.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {})
    throw unavailable()
  }
}
