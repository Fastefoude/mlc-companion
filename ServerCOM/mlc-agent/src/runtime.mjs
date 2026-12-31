import fs from 'node:fs'
import { loadAgentConfiguration } from './configuration.mjs'
import { createEnrollmentClient } from './enrollment-client.mjs'
import { createAgentLoop } from './agent-loop.mjs'
import { createRebootPrivilegedClient } from './reboot-privileged-client.mjs'
import { createRebootPrerequisites } from './reboot-prerequisites.mjs'
import { createRebootExecutor } from './reboot-executor.mjs'
import { createServerComTelemetryClient } from './telemetry-client.mjs'
import { createBootIdentity } from './boot-identity.mjs'
import { createLocalDeviceIdentity } from './device-identity.mjs'
import { createRealtimeVariablesPuller, realtimeVariablesEventId } from './realtime-variables.mjs'
import { createRebootAnnouncer } from './reboot-announcer.mjs'
import { determineSourceAddress as defaultDetermineSourceAddress } from './source-address.mjs'
import { isUsableRebootAddress } from './reboot-address.mjs'

const BOOTSTRAP_PATH = '/var/lib/mlc-agent/bootstrap.json'
const DEFAULT_INTERVAL_MS = 30_000
const DEFAULT_RETRY_DELAY_MS = 5_000
const DEFAULT_MAX_RETRY_DELAY_MS = 300_000

function runtimeUnavailable() {
  const error = new Error('Runtime mlc-agent indisponible.')
  error.code = 'MLC_AGENT_RUNTIME_UNAVAILABLE'
  return error
}

const ENROLLMENT_FAILURE_CATEGORIES = new Set([
  'transport',
  'tls',
  'http_status',
  'validation',
  'persistence',
  'indeterminate',
])

const REALTIME_VARIABLES_FAILURE_CATEGORIES = new Set([
  'auth',
  'transport',
  'timeout',
  'http_status',
  'validation',
  'unavailable',
])

function realtimeVariablesFailureCategory(error) {
  return REALTIME_VARIABLES_FAILURE_CATEGORIES.has(error?.category)
    ? error.category
    : 'unavailable'
}

const REALTIME_VARIABLES_DIAGNOSTIC_CODES = new Set([
  'no_response',
  'http_status',
  'content_type',
  'transport',
  'timeout',
  'publication',
])

function realtimeVariablesFailureEvent(error, stage = 'pull') {
  const category = realtimeVariablesFailureCategory(error)
  const event = { event: 'mlc_agent.realtime_variables_pull_failed', category }
  if (stage === 'publication') return Object.freeze({ ...event, stage: 'publication', code: 'publication' })
  const diagnostic = error?.realtimeVariablesDiagnostic
  const code = REALTIME_VARIABLES_DIAGNOSTIC_CODES.has(diagnostic?.code)
    ? diagnostic.code
    : (category === 'transport' || category === 'timeout' ? category : null)
  if (code === null) return Object.freeze(event)
  event.stage = 'pull'
  event.code = code
  if (Number.isInteger(diagnostic?.httpStatus) && diagnostic.httpStatus >= 100 && diagnostic.httpStatus <= 599) event.httpStatus = diagnostic.httpStatus
  if (typeof diagnostic?.contentTypeJson === 'boolean') event.contentTypeJson = diagnostic.contentTypeJson
  return Object.freeze(event)
}

function enrollmentFailureEvent(error) {
  const failure = error?.enrollmentFailure
  const category = ENROLLMENT_FAILURE_CATEGORIES.has(failure?.category)
    ? failure.category
    : 'indeterminate'
  const event = { event: 'mlc_agent.enrollment_failed', category }
  if (category === 'http_status' && Number.isInteger(failure?.httpStatus)
    && failure.httpStatus >= 100 && failure.httpStatus <= 599) event.httpStatus = failure.httpStatus
  return Object.freeze(event)
}

function defaultLogger() {
  return Object.freeze({
    info(event) {
      process.stdout.write(`${JSON.stringify(event)}\n`)
    },
  })
}

function publicSnapshot(configuration, state) {
  if (state === 'stopped') return Object.freeze({ state })
  return Object.freeze({
    state,
    configuration: Object.freeze({
      enabled: configuration.enabled,
      central: Object.freeze({ baseUrl: configuration.central.baseUrl }),
      device: configuration.device
        ? Object.freeze({ publicId: configuration.device.publicId })
        : null,
    }),
  })
}

export function createMlcAgentRuntime({
  configuration: injectedConfiguration,
  loadConfiguration = loadAgentConfiguration,
  bootstrapExists = () => fs.existsSync(BOOTSTRAP_PATH),
  enrollmentClient = createEnrollmentClient(),
  createLoop = (options) => createAgentLoop(options),
  createRebootPrivilegedClient: buildRebootPrivilegedClient = createRebootPrivilegedClient,
  createRebootPrerequisites: buildRebootPrerequisites = createRebootPrerequisites,
  createRebootExecutor: buildRebootExecutor = createRebootExecutor,
  // La fabrique par défaut doit transmettre ses options au client réel : sinon
  // l'injection `bootIdentity` du runtime serait silencieusement ignorée et
  // aucun `variables.bootId` ne serait produit dans le chemin par défaut.
  createTelemetry = (options) => createServerComTelemetryClient(options),
  determineSourceAddress = defaultDetermineSourceAddress,
  telemetryClientOptions = {},
  createRealtimePuller = (options) => createRealtimeVariablesPuller(options),
  realtimePullerOptions = {},
  bootIdentity = createBootIdentity(),
  // Identité locale de l'agent (deviceId du certificat client mTLS) : elle
  // permet de refuser localement une intention reboot visant un autre appareil.
  deviceIdentity = createLocalDeviceIdentity(),
  timers = globalThis,
  intervalMs = DEFAULT_INTERVAL_MS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  maxRetryDelayMs = DEFAULT_MAX_RETRY_DELAY_MS,
  logger = defaultLogger(),
  now = () => new Date(),
} = {}) {
  if (typeof loadConfiguration !== 'function' || typeof bootstrapExists !== 'function'
    || !enrollmentClient || typeof enrollmentClient.enroll !== 'function'
    || typeof createLoop !== 'function' || typeof buildRebootPrivilegedClient !== 'function' || typeof createTelemetry !== 'function' || typeof createRealtimePuller !== 'function' || typeof determineSourceAddress !== 'function'
    || typeof buildRebootPrerequisites !== 'function' || typeof buildRebootExecutor !== 'function'
    || !bootIdentity || typeof bootIdentity.read !== 'function'
    || !deviceIdentity || typeof deviceIdentity.read !== 'function'
    || telemetryClientOptions === null || typeof telemetryClientOptions !== 'object' || Array.isArray(telemetryClientOptions)
    || !timers || typeof timers.setTimeout !== 'function' || typeof timers.clearTimeout !== 'function'
    || !Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 300_000
    || !Number.isInteger(retryDelayMs) || retryDelayMs < 1 || retryDelayMs > 300_000
    || !Number.isInteger(maxRetryDelayMs) || maxRetryDelayMs < retryDelayMs || maxRetryDelayMs > 300_000
    || !logger || typeof logger.info !== 'function' || typeof now !== 'function') {
    throw new TypeError('Dépendances runtime invalides.')
  }

  // `createMain` a déjà chargé la configuration : la lui repasser évite une
  // seconde lecture du fichier et toute divergence entre les deux lectures.
  const providedConfiguration = injectedConfiguration === undefined ? null : injectedConfiguration

  let state = 'stopped'
  let configuration = null
  let loop = null
  let telemetry = null
  let rebootAnnouncer = null
  let realtimePuller = null
  let pendingRealtimeEvent = null
  let localDeviceId = null
  let timer = null
  let failures = 0
  const reportedRebootBootIds = new Set()

  const schedule = (delay) => {
    if (state !== 'idle' || timer !== null) return
    timer = timers.setTimeout(async () => {
      timer = null
      if (state !== 'idle') return
      let failed = false
      let loopOutcome = null
      try {
        loopOutcome = await loop.runOnce()
      } catch {
        failed = true
        logger.info({ event: 'mlc_agent.loop_failed' })
      }
      try {
        await telemetry.publish({ configuration })
      } catch {
        failed = true
        logger.info({ event: 'mlc_agent.telemetry_failed' })
      }
      try {
        const refresh = loopOutcome?.action === 'refresh-daily-variables' ? loopOutcome.refresh : null
        if (!localDeviceId || (refresh && refresh.deviceId !== localDeviceId)) throw runtimeUnavailable()
        if (pendingRealtimeEvent === null || refresh !== null) {
          const collection = refresh === null ? null : Object.freeze({ kind: 'daily-refresh', requestId: refresh.requestId, deviceId: refresh.deviceId, completedAt: now().toISOString() })
          const snapshot = await realtimePuller.pull(collection ? { collection } : undefined)
          if (collection && (snapshot.collection?.requestId !== collection.requestId || snapshot.collection?.deviceId !== collection.deviceId || snapshot.collection?.kind !== collection.kind)) throw runtimeUnavailable()
          const bootId = await bootIdentity.read()
          const deviceId = configuration.device?.publicId ?? localDeviceId
          pendingRealtimeEvent = Object.freeze({
            eventId: realtimeVariablesEventId(deviceId, bootId, snapshot.collectedAt), type: 'realtime_variables',
            occurredAt: snapshot.collectedAt, payload: snapshot,
          })
        }
        try {
          await telemetry.publishEvents({ configuration, events: [pendingRealtimeEvent], expectedDeviceId: localDeviceId })
          pendingRealtimeEvent = null
        } catch (error) {
          logger.info(realtimeVariablesFailureEvent(error, 'publication'))
        }
      } catch (error) {
        logger.info(realtimeVariablesFailureEvent(error))
      }
      if (state !== 'idle') return
      failures = failed ? failures + 1 : 0
      const backoff = Math.min(maxRetryDelayMs, retryDelayMs * (2 ** Math.min(failures - 1, 8)))
      schedule(failed ? backoff : intervalMs)
    }, delay)
  }

  return Object.freeze({
    snapshot() {
      return publicSnapshot(configuration, state)
    },
    async start() {
      if (state !== 'stopped') return publicSnapshot(configuration, state)
      configuration = providedConfiguration ?? loadConfiguration()
      state = configuration.enabled ? 'idle' : 'disabled'
      logger.info({ event: 'mlc_agent.started', enabled: configuration.enabled })
      if (state === 'idle') {
        try {
          if (bootstrapExists()) {
            state = 'enrolling'
            await enrollmentClient.enroll()
            state = 'idle'
            logger.info({ event: 'mlc_agent.enrollment_succeeded' })
          }
          // Frontière reboot composée à chaque démarrage, fermée par défaut.
          // Elle ne s'ouvre que si `agent.json` porte `rebootEnabled: true` :
          // les prérequis R-01/R-02/R-03 et le port d'exécution ne sont alors
          // matérialisés que dans ce cas, et restent chacun fermés en cas
          // d'échec de sonde.
          const rebootEnabled = configuration.rebootEnabled === true
          // L'identité locale issue du SAN mTLS est requise pour vérifier toute
          // commande ciblée (refresh et reboot), sans jamais l'afficher.
          localDeviceId = null
          try {
            localDeviceId = deviceIdentity.read()
          } catch {
            logger.info({ event: 'mlc_agent.device_identity_unavailable' })
          }
          // `buildRebootExecutor()` retourne { run: fn } : passer l'objet entier
          // fermerait la frontière (garde `typeof run !== 'function'`) et tuerait
          // le service au démarrage — passer la fonction.
          const rebootPrerequisitesBuilt = rebootEnabled ? buildRebootPrerequisites() : null
          const rebootExecutor = rebootEnabled ? buildRebootExecutor() : null
          const rebootPrivilegedClient = buildRebootPrivilegedClient({
            enabled: rebootEnabled,
            runtimePrerequisites: rebootPrerequisitesBuilt,
            run: rebootExecutor ? rebootExecutor.run : null,
          })
          loop = createLoop({ configuration, privilegedClient: rebootPrivilegedClient, localDeviceId })
          telemetry = createTelemetry({ ...telemetryClientOptions, bootIdentity })
          realtimePuller = createRealtimePuller(realtimePullerOptions)
          if (!loop || typeof loop.runOnce !== 'function'
            || !telemetry || typeof telemetry.publish !== 'function'
            || !realtimePuller || typeof realtimePuller.pull !== 'function') throw runtimeUnavailable()
          if (typeof telemetry.publishEvents === 'function') {
            try {
              const bootId = await bootIdentity.read()
              if (!reportedRebootBootIds.has(bootId)) {
                await telemetry.publishEvents({
                  configuration,
                  events: [Object.freeze({ eventId: bootId, type: 'reboot_executed', occurredAt: now().toISOString(), payload: Object.freeze({ bootId }) })],
                })
                reportedRebootBootIds.add(bootId)
              }
            } catch {
              // L’événement post-boot est best-effort : l’agent reste disponible.
            }
          }
          if (typeof telemetry.announceRebootDestination === 'function') {
            const activeConfiguration = configuration
            const activeTelemetry = telemetry
            rebootAnnouncer = createRebootAnnouncer({
              timers,
              detect: async () => {
                const host = await determineSourceAddress({ destination: new URL(activeConfiguration.central.baseUrl).hostname })
                if (!isUsableRebootAddress(host)) throw runtimeUnavailable()
                return host
              },
              send: (host) => activeTelemetry.announceRebootDestination({ configuration: activeConfiguration, host }),
              onFailure: () => logger.info({ event: 'mlc_agent.reboot_address_announcement_failed' }),
            })
            rebootAnnouncer.start()
          }
          schedule(0)
        } catch (error) {
          rebootAnnouncer?.stop()
          rebootAnnouncer = null
          state = 'stopped'
          configuration = null
          loop = null
          telemetry = null
          realtimePuller = null
          pendingRealtimeEvent = null
          if (timer !== null) timers.clearTimeout(timer)
          timer = null
          logger.info(enrollmentFailureEvent(error))
          throw runtimeUnavailable()
        }
      }
      return publicSnapshot(configuration, state)
    },
    async stop() {
      if (state === 'stopped') return publicSnapshot(null, state)
      state = 'stopping'
      await rebootAnnouncer?.stop()
      rebootAnnouncer = null
      state = 'stopped'
      configuration = null
      loop = null
      telemetry = null
      realtimePuller = null
      pendingRealtimeEvent = null
      failures = 0
      if (timer !== null) timers.clearTimeout(timer)
      timer = null
      logger.info({ event: 'mlc_agent.stopped' })
      return publicSnapshot(null, state)
    },
  })
}
