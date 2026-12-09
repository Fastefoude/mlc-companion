import fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'

const BOOTSTRAP_PATH = '/var/lib/mlc-agent/bootstrap.json'
const BOOTSTRAP_MODE = 0o600
const BOOTSTRAP_TOKEN = /^[A-Za-z0-9_-]{43}$/
const REBOOT_TOKEN = /^[a-f0-9]{64}$/
const REBOOT_BASE_URL = /^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/

function unavailable() {
  const error = new Error('Bootstrap mlc-agent indisponible.')
  error.code = 'MLC_AGENT_BOOTSTRAP_UNAVAILABLE'
  return error
}

function expectedId(value, resolver) {
  if (Number.isInteger(value) && value >= 0) return value
  if (typeof resolver === 'function') return resolver()
  throw unavailable()
}

function normalizeReboot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'baseUrl,token'
    || typeof value.token !== 'string' || !REBOOT_TOKEN.test(value.token)
    || typeof value.baseUrl !== 'string') throw unavailable()
  const match = REBOOT_BASE_URL.exec(value.baseUrl)
  if (!match) throw unavailable()
  for (const part of match.slice(1, 5)) {
    const octet = Number(part)
    if (octet < 0 || octet > 255 || String(octet) !== part) throw unavailable()
  }
  const port = Number(match[5])
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw unavailable()
  return Object.freeze({ baseUrl: value.baseUrl, token: value.token })
}

function normalize(value) {
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join(',') : ''
  // Le canal reboot (secret ServerCOM↔Centrale) est facultatif : une invitation
  // sans redémarrage distant reste valide et n'ajoute aucune clé.
  if (keys !== 'central,enrollmentCa,formatVersion,token'
    && keys !== 'central,enrollmentCa,formatVersion,reboot,token') throw unavailable()
  if (value.formatVersion !== 1 || typeof value.token !== 'string' || !BOOTSTRAP_TOKEN.test(value.token)
    || !value.central || typeof value.central !== 'object' || Array.isArray(value.central)
    || Object.keys(value.central).join(',') !== 'baseUrl' || typeof value.central.baseUrl !== 'string'
    || !value.enrollmentCa || typeof value.enrollmentCa !== 'object' || Array.isArray(value.enrollmentCa)
    || Object.keys(value.enrollmentCa).join(',') !== 'certificatePem'
    || typeof value.enrollmentCa.certificatePem !== 'string' || !CERTIFICATE.test(value.enrollmentCa.certificatePem)) throw unavailable()

  let baseUrl
  try {
    baseUrl = new URL(value.central.baseUrl)
  } catch {
    throw unavailable()
  }
  if (baseUrl.protocol !== 'https:' || !baseUrl.hostname || baseUrl.username || baseUrl.password
    || baseUrl.search || baseUrl.hash || baseUrl.pathname !== '/') throw unavailable()

  const normalized = {
    formatVersion: 1,
    token: value.token,
    central: Object.freeze({ baseUrl: baseUrl.origin }),
    enrollmentCa: Object.freeze({ certificatePem: value.enrollmentCa.certificatePem }),
  }
  if (keys === 'central,enrollmentCa,formatVersion,reboot,token') {
    normalized.reboot = normalizeReboot(value.reboot)
  }
  return Object.freeze(normalized)
}

export function loadBootstrapInvitation({
  filesystem = fs,
  bootstrapPath = BOOTSTRAP_PATH,
  expectedUserId,
  expectedGroupId,
} = {}) {
  try {
    const metadata = filesystem.lstatSync(bootstrapPath)
    if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o777) !== BOOTSTRAP_MODE
      || metadata.uid !== expectedId(expectedUserId, process.getuid)
      || metadata.gid !== expectedId(expectedGroupId, process.getgid)) throw unavailable()
    return normalize(JSON.parse(filesystem.readFileSync(bootstrapPath, 'utf8')))
  } catch (error) {
    if (error?.code === 'MLC_AGENT_BOOTSTRAP_UNAVAILABLE') throw error
    throw unavailable()
  }
}

export async function removeBootstrapInvitation({
  filesystem = fsPromises,
  bootstrapPath = BOOTSTRAP_PATH,
} = {}) {
  if (!filesystem || typeof filesystem.unlink !== 'function' || bootstrapPath !== BOOTSTRAP_PATH) throw unavailable()
  try {
    await filesystem.unlink(BOOTSTRAP_PATH)
  } catch {
    throw unavailable()
  }
}
