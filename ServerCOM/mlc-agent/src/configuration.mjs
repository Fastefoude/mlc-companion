import fs from 'node:fs'

const CONFIGURATION_PATH = '/etc/mlc-agent/agent.json'
const FILE_MODE = 0o640
const PUBLIC_ID = /^[\x21-\x7e]{1,128}$/
const REALTIME_VARIABLES_INTERVAL_DEFAULT_MS = 30_000
const REALTIME_VARIABLES_INTERVAL_MIN_MS = 1_000
const REALTIME_VARIABLES_INTERVAL_MAX_MS = 300_000
const REQUIRED_KEYS = Object.freeze(['central', 'enabled', 'formatVersion'])
const ALLOWED_KEYS = Object.freeze(['central', 'device', 'enabled', 'formatVersion', 'rebootEnabled', 'realtimeVariablesIntervalMs'])

function unavailable() {
  const error = new Error('Configuration mlc-agent indisponible.')
  error.code = 'MLC_AGENT_CONFIGURATION_UNAVAILABLE'
  return error
}

function resolveExpectedGroupId(expectedGroupId) {
  if (Number.isInteger(expectedGroupId) && expectedGroupId >= 0) return expectedGroupId
  if (typeof process.getgid === 'function') return process.getgid()
  throw unavailable()
}

function freezeConfiguration(configuration) {
  return Object.freeze({
    formatVersion: configuration.formatVersion,
    enabled: configuration.enabled,
    rebootEnabled: configuration.rebootEnabled,
    realtimeVariablesIntervalMs: configuration.realtimeVariablesIntervalMs,
    central: Object.freeze({ baseUrl: configuration.central.baseUrl }),
    device: configuration.device ? Object.freeze({ publicId: configuration.device.publicId }) : null,
  })
}

function normalizeConfiguration(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable()
  const keys = Object.keys(value)
  if (keys.some((key) => !ALLOWED_KEYS.includes(key))) throw unavailable()
  if (REQUIRED_KEYS.some((key) => !keys.includes(key))) throw unavailable()
  if (value.formatVersion !== 1 || typeof value.enabled !== 'boolean') throw unavailable()
  // `rebootEnabled` est facultatif et ouvert par défaut : la frontière reboot
  // de l'agent est active sans clé ; `rebootEnabled: false` la ferme. Toute
  // autre valeur que true/false est refusée plutôt que convertie.
  if (keys.includes('rebootEnabled') && typeof value.rebootEnabled !== 'boolean') throw unavailable()
  if (keys.includes('realtimeVariablesIntervalMs')
    && (!Number.isInteger(value.realtimeVariablesIntervalMs)
      || value.realtimeVariablesIntervalMs < REALTIME_VARIABLES_INTERVAL_MIN_MS
      || value.realtimeVariablesIntervalMs > REALTIME_VARIABLES_INTERVAL_MAX_MS)) throw unavailable()
  if (!value.central || typeof value.central !== 'object' || Array.isArray(value.central)
    || Object.keys(value.central).length !== 1 || typeof value.central.baseUrl !== 'string') throw unavailable()
  // `device` est optionnel : `publicId` est une donnée système attribuée par
  // l'enrôlement (SAN du certificat client), jamais une condition de démarrage.
  if (keys.includes('device')) {
    if (!value.device || typeof value.device !== 'object' || Array.isArray(value.device)
      || Object.keys(value.device).length !== 1 || typeof value.device.publicId !== 'string'
      || !PUBLIC_ID.test(value.device.publicId)) throw unavailable()
  }

  let baseUrl
  try {
    baseUrl = new URL(value.central.baseUrl)
  } catch {
    throw unavailable()
  }
  if (baseUrl.protocol !== 'https:' || !baseUrl.hostname || baseUrl.username || baseUrl.password
    || baseUrl.search || baseUrl.hash || baseUrl.pathname !== '/') throw unavailable()

  return freezeConfiguration({
    formatVersion: 1,
    enabled: value.enabled,
    rebootEnabled: keys.includes('rebootEnabled') ? value.rebootEnabled : true,
    realtimeVariablesIntervalMs: keys.includes('realtimeVariablesIntervalMs')
      ? value.realtimeVariablesIntervalMs
      : REALTIME_VARIABLES_INTERVAL_DEFAULT_MS,
    central: { baseUrl: baseUrl.origin },
    device: keys.includes('device') ? { publicId: value.device.publicId } : null,
  })
}

export function loadAgentConfiguration({
  filesystem = fs,
  configPath = CONFIGURATION_PATH,
  expectedGroupId,
} = {}) {
  try {
    const metadata = filesystem.lstatSync(configPath)
    if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o777) !== FILE_MODE
      || metadata.uid !== 0 || metadata.gid !== resolveExpectedGroupId(expectedGroupId)) throw unavailable()
    return normalizeConfiguration(JSON.parse(filesystem.readFileSync(configPath, 'utf8')))
  } catch (error) {
    if (error?.code === 'MLC_AGENT_CONFIGURATION_UNAVAILABLE') throw error
    throw unavailable()
  }
}
