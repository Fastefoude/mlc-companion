import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RESTART_SCHEDULES, parseRestartTime } from './restart-schedule.mjs'
import { normalizeInfluxEventsHostname } from './influx-events-url.mjs'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOCAL_DATABASE_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
const DEFAULT_LEASE_EXPIRY_WORKER_INTERVAL_MS = 5_000
const MINIMUM_LEASE_EXPIRY_WORKER_INTERVAL_MS = 1_000
const MAXIMUM_LEASE_EXPIRY_WORKER_INTERVAL_MS = 60_000
const CONFIG_CHECK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

function isInside(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate))
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function loadEnrollmentCa(environment) {
  const certificateFile = environment.MLC_ENROLLMENT_CA_CERTIFICATE_FILE
  const privateKeyFile = environment.MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE
  if (certificateFile === undefined && privateKeyFile === undefined) return null
  if (typeof certificateFile !== 'string' || certificateFile.length === 0
    || typeof privateKeyFile !== 'string' || privateKeyFile.length === 0) {
    throw new Error('Les fichiers de CA d’enrôlement doivent être fournis ensemble.')
  }
  if (isInside(PROJECT_ROOT, certificateFile) || isInside(PROJECT_ROOT, privateKeyFile)) {
    throw new Error('Les fichiers de CA d’enrôlement ne peuvent pas être placés dans le dépôt.')
  }
  return Object.freeze({ certificateFile, privateKeyFile })
}

function loadHttpsListener(environment, enrollmentCa) {
  const certificateFile = environment.MLC_HTTPS_SERVER_CERTIFICATE_FILE
  const privateKeyFile = environment.MLC_HTTPS_SERVER_PRIVATE_KEY_FILE
  if (certificateFile === undefined && privateKeyFile === undefined) return null
  if (typeof certificateFile !== 'string' || certificateFile.length === 0
    || typeof privateKeyFile !== 'string' || privateKeyFile.length === 0) {
    throw new Error('Les fichiers HTTPS du serveur doivent être fournis ensemble.')
  }
  if (!enrollmentCa) {
    throw new Error('Le listener HTTPS mTLS exige la CA d’enrôlement.')
  }
  if (isInside(PROJECT_ROOT, certificateFile) || isInside(PROJECT_ROOT, privateKeyFile)) {
    throw new Error('Les fichiers HTTPS du serveur ne peuvent pas être placés dans le dépôt.')
  }
  return Object.freeze({ certificateFile, privateKeyFile, caCertificateFile: enrollmentCa.certificateFile })
}

export function loadBackupConfig(environment, artifactStorageRoot) {
  const keyFile = environment.MLC_BACKUP_KEY_FILE
  const root = environment.MLC_BACKUP_ROOT
  if (keyFile === undefined && root === undefined) return null
  if (typeof keyFile !== 'string' || keyFile.length === 0 || typeof root !== 'string' || root.length === 0) {
    throw new Error('MLC_BACKUP_KEY_FILE et MLC_BACKUP_ROOT doivent être fournis ensemble.')
  }
  if (isInside(PROJECT_ROOT, keyFile) || isInside(PROJECT_ROOT, root)) {
    throw new Error('La clé et la racine de sauvegarde ne peuvent pas être placées dans le dépôt.')
  }
  if (isInside(artifactStorageRoot, root) || isInside(root, artifactStorageRoot)) {
    throw new Error('La racine de sauvegarde doit être distincte du stockage d’artefacts actif.')
  }
  if (isInside(root, keyFile)) {
    throw new Error('La clé de sauvegarde ne peut pas être stockée dans la racine de sauvegarde.')
  }
  return Object.freeze({ keyFile, root })
}

const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', '::1', 'localhost'])
const HOST_PATTERN = /^[0-9A-Za-z.-]{1,253}$/

function loadPublicBaseUrl(environment, allowInsecureHttp) {
  const raw = environment.MLC_PUBLIC_BASE_URL
  if (raw === undefined || raw === null || String(raw).trim() === '') return null
  let url
  try {
    url = new URL(String(raw).trim())
  } catch {
    throw new Error('MLC_PUBLIC_BASE_URL doit être une URL valide.')
  }
  const allowedProtocols = allowInsecureHttp ? ['https:', 'http:'] : ['https:']
  if (!allowedProtocols.includes(url.protocol) || url.hostname.length === 0 || url.username !== ''
    || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(`MLC_PUBLIC_BASE_URL doit être une origine ${allowInsecureHttp ? 'HTTP ou HTTPS' : 'HTTPS'} canonique (https://hôte[:port]).`)
  }
  return url.origin
}

/**
 * Mode HTTP non chiffré, explicitement demandé par l'opérateur.
 * Refusé par défaut : sans ce drapeau, un bind non-loopback et une URL
 * publique non HTTPS restent impossibles.
 */
function loadAllowInsecureHttp(environment) {
  const raw = environment.MLC_ALLOW_INSECURE_HTTP
  if (raw === undefined || raw === null || String(raw).trim() === '') return false
  const value = String(raw).trim().toLowerCase()
  if (value === '1' || value === 'true') return true
  if (value === '0' || value === 'false') return false
  throw new Error('MLC_ALLOW_INSECURE_HTTP doit valoir 0/1 ou true/false.')
}

/**
 * Voie reboot distante : désactivée par défaut. Seules les valeurs explicites
 * 'true' / 'false' sont acceptées ; toute autre valeur est refusée (fail-closed)
 * pour qu'une faute de frappe n'active jamais un redémarrage distant.
 */
function loadRebootEnabled(environment) {
  const raw = environment.MLC_REBOOT_ENABLED
  // Voie reboot activée par défaut (décision administrateur). La variable reste
  // lue pour couper explicitement avec 'false' ; toute autre valeur est refusée.
  if (raw === undefined) return true
  if (raw === 'true') return true
  if (raw === 'false') return false
  throw new Error("MLC_REBOOT_ENABLED doit valoir exactement 'true' ou 'false'.")
}

function loadInfluxEventsConfig(environment, deploymentTarget) {
  const enabled = environment.MLC_INFLUX_EVENTS_ENABLED
  if (enabled === undefined || enabled === 'false') return null
  if (enabled !== 'true') {
    throw new Error("MLC_INFLUX_EVENTS_ENABLED doit valoir exactement 'true' ou 'false'.")
  }

  const url = environment.MLC_INFLUX_EVENTS_URL
  const org = environment.MLC_INFLUX_EVENTS_ORG
  const tokenFile = environment.MLC_INFLUX_EVENTS_TOKEN_FILE
  if (typeof url !== 'string' || url.length === 0) throw new Error('MLC_INFLUX_EVENTS_URL est requis lorsque le relais InfluxDB est activé.')
  if (typeof org !== 'string' || org.length === 0) throw new Error('MLC_INFLUX_EVENTS_ORG est requis lorsque le relais InfluxDB est activé.')
  if (typeof tokenFile !== 'string' || tokenFile.length === 0) throw new Error('MLC_INFLUX_EVENTS_TOKEN_FILE est requis lorsque le relais InfluxDB est activé.')
  if (isInside(PROJECT_ROOT, tokenFile)) throw new Error('Le jeton InfluxDB ne peut pas être placé dans le dépôt.')

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('MLC_INFLUX_EVENTS_URL doit être une URL HTTP(S) valide.')
  }
  const allowedHosts = new Set(LOCAL_DATABASE_HOSTS)
  if (deploymentTarget === 'docker-debian') allowedHosts.add('influxdb')
  if (!['http:', 'https:'].includes(parsed.protocol) || !allowedHosts.has(normalizeInfluxEventsHostname(parsed.hostname))
    || parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('MLC_INFLUX_EVENTS_URL doit viser le relais InfluxDB local sans identifiants.')
  }

  return Object.freeze({ url: parsed.origin, org, bucket: 'mlc_agent_events', tokenFile })
}

function loadHttpListener(environment, httpsListener, allowInsecureHttp = false) {
  const rawHost = environment.MLC_HTTP_HOST
  const rawPort = environment.MLC_HTTP_PORT

  const host = rawHost === undefined ? '127.0.0.1' : rawHost
  if (typeof host !== 'string' || !HOST_PATTERN.test(host)) {
    throw new Error('MLC_HTTP_HOST doit être une adresse ou un nom d’hôte valide.')
  }

  const port = rawPort === undefined ? 8780 : Number(rawPort)
  if (rawPort !== undefined && (typeof rawPort !== 'string' || rawPort.trim() === '')) {
    throw new Error('MLC_HTTP_PORT doit être un entier entre 1 et 65535.')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('MLC_HTTP_PORT doit être un entier entre 1 et 65535.')
  }

  // Un bind non-loopback expose l’API au réseau : TLS obligatoire, jamais de
  // HTTP en clair sur le LAN — sauf dérogation explicite MLC_ALLOW_INSECURE_HTTP.
  if (!LOOPBACK_HOSTS.includes(host) && httpsListener === null && !allowInsecureHttp) {
    throw new Error('Un bind non-loopback de MLC_HTTP_HOST exige TLS (MLC_HTTPS_SERVER_CERTIFICATE_FILE et MLC_HTTPS_SERVER_PRIVATE_KEY_FILE), ou MLC_ALLOW_INSECURE_HTTP=1 pour un HTTP en clair explicitement assumé.')
  }

  return Object.freeze({ httpHost: host, httpPort: port })
}

export function loadConfig(environment = process.env) {
  const databaseUrl = environment.MLC_DATABASE_URL
  if (!databaseUrl) {
    throw new Error('MLC_DATABASE_URL est requis.')
  }

  let parsed
  try {
    parsed = new URL(databaseUrl)
  } catch {
    throw new Error('MLC_DATABASE_URL doit être une URL PostgreSQL valide.')
  }

  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('MLC_DATABASE_URL doit utiliser le protocole PostgreSQL.')
  }

  const deploymentTarget = environment.MLC_DEPLOYMENT_TARGET ?? 'local'
  const allowedHosts = new Set(LOCAL_DATABASE_HOSTS)
  if (deploymentTarget === 'docker-debian') {
    allowedHosts.add('postgres')
  }

  if (!allowedHosts.has(parsed.hostname)) {
    throw new Error('MLC_DATABASE_URL doit viser une instance PostgreSQL locale.')
  }

  const operatorCredentialsFile = environment.MLC_OPERATOR_CREDENTIALS_FILE
  if (typeof operatorCredentialsFile !== 'string' || operatorCredentialsFile.length === 0) {
    throw new Error('MLC_OPERATOR_CREDENTIALS_FILE est requis.')
  }

  const artifactStorageRoot = environment.MLC_ARTIFACT_STORAGE_ROOT
  if (typeof artifactStorageRoot !== 'string' || artifactStorageRoot.length === 0) {
    throw new Error('MLC_ARTIFACT_STORAGE_ROOT est requis.')
  }

  const rawLeaseExpiryWorkerInterval = environment.MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS
  const leaseExpiryWorkerIntervalMilliseconds = rawLeaseExpiryWorkerInterval === undefined
    ? DEFAULT_LEASE_EXPIRY_WORKER_INTERVAL_MS
    : Number(rawLeaseExpiryWorkerInterval)
  if (!Number.isInteger(leaseExpiryWorkerIntervalMilliseconds)
    || leaseExpiryWorkerIntervalMilliseconds < MINIMUM_LEASE_EXPIRY_WORKER_INTERVAL_MS
    || leaseExpiryWorkerIntervalMilliseconds > MAXIMUM_LEASE_EXPIRY_WORKER_INTERVAL_MS) {
    throw new Error(`MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS doit être un entier entre ${MINIMUM_LEASE_EXPIRY_WORKER_INTERVAL_MS} et ${MAXIMUM_LEASE_EXPIRY_WORKER_INTERVAL_MS}.`)
  }

  const enrollmentCa = loadEnrollmentCa(environment)
  const httpsListener = loadHttpsListener(environment, enrollmentCa)
  const allowInsecureHttp = loadAllowInsecureHttp(environment)
  const backup = loadBackupConfig(environment, artifactStorageRoot)
  const listener = loadHttpListener(environment, httpsListener, allowInsecureHttp)
  const rebootEnabled = loadRebootEnabled(environment)
  const influxEvents = loadInfluxEventsConfig(environment, deploymentTarget)
  // Adresse publique du Central, telle que saisie côté Pi. Absente = code
  // d'enrôlement non généré : aucune URL n'est devinée depuis l'en-tête Host.
  const publicBaseUrl = loadPublicBaseUrl(environment, allowInsecureHttp)

  // Redémarrage périodique : le serveur sort en 75 et le lanceur le relance.
  const restartSchedule = environment.MLC_RESTART_SCHEDULE ?? 'off'
  if (!RESTART_SCHEDULES.includes(restartSchedule)) {
    throw new Error('MLC_RESTART_SCHEDULE doit valoir off, weekly ou monthly.')
  }
  const restartTime = environment.MLC_RESTART_TIME ?? '03:00'
  parseRestartTime(restartTime)
  const configCheckTime = environment.MLC_CONFIG_CHECK_TIME ?? '04:00'
  if (typeof configCheckTime !== 'string' || !CONFIG_CHECK_TIME_PATTERN.test(configCheckTime)) {
    throw new Error('MLC_CONFIG_CHECK_TIME doit être une heure locale HH:MM.')
  }
  // Fichier d'environnement réécrit par l'interface (port, planification).
  // Absent = réglages en lecture seule, ce qui est le cas hors lanceur.
  const envFile = environment.MLC_ENV_FILE && environment.MLC_ENV_FILE.length > 0
    ? environment.MLC_ENV_FILE
    : null

  return Object.freeze({
    databaseUrl,
    operatorCredentialsFile,
    artifactStorageRoot,
    backup,
    enrollmentCa,
    httpsListener,
    publicBaseUrl,
    allowInsecureHttp,
    restartSchedule,
    restartTime,
    configCheckTime,
    rebootEnabled,
    influxEvents,
    envFile,
    protocol: httpsListener ? 'https' : 'http',
    deploymentTarget,
    httpHost: listener.httpHost,
    httpPort: listener.httpPort,
    leaseExpiryWorkerIntervalMilliseconds,
  })
}
