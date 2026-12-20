import { readFileSync } from 'node:fs'
import { loadConfig } from './config.mjs'
import { createEnvFileStore } from './env-file-store.mjs'
import { createConfigPullClient } from './config-pull-client.mjs'
import { nextRestartAt } from './restart-schedule.mjs'
import { createAuditLogRepository } from './audit-log-repository.mjs'
import { createArtifactStore } from './artifact-store.mjs'
import { createDeviceIdentityRepository } from './device-identity-repository.mjs'
import { createDeviceRepository } from './device-repository.mjs'
import { createDeviceReportRepository } from './device-report-repository.mjs'
import { createAgentEventRepository } from './agent-event-repository.mjs'
import { createDailyRefreshRepository } from './daily-refresh-repository.mjs'
import { createAgentEventRetentionWorker } from './agent-event-retention-worker.mjs'
import { createConfigProjectionWorker } from './config-projection-worker.mjs'
import { createDeviceConfigFingerprintRepository } from './device-config-fingerprint-repository.mjs'
import { createEnrollmentCertificateService } from './enrollment-certificate-service.mjs'
import { createCertificateRenewalService } from './certificate-renewal-service.mjs'
import { createEnrollmentRepository } from './enrollment-repository.mjs'
import { createMtlsAuthenticator } from './mtls-authenticator.mjs'
import { createHealthServer } from './http-server.mjs'
import { createOperatorCredentialStore } from './operator-credential-store.mjs'
import { createOperatorSessionStore } from './operator-session-store.mjs'
import { createLeaseExpiryWorker } from './lease-expiry-worker.mjs'
import { createOperationRepository } from './operation-repository.mjs'
import { createInfluxEventsRelay } from './influx-events-relay.mjs'
import { createInfluxEventsReader } from './influx-events-reader.mjs'
import { createPostgresDatabase } from './postgres-database.mjs'

export function createApplication({
  environment = process.env,
  createDatabase = createPostgresDatabase,
  createCredentialStore = createOperatorCredentialStore,
  createSessionStore = createOperatorSessionStore,
  createAuditLog = createAuditLogRepository,
  createArtifactStore: buildArtifactStore = createArtifactStore,
  createOperationRepository: buildOperationRepository = createOperationRepository,
  createLeaseExpiryWorker: buildLeaseExpiryWorker = createLeaseExpiryWorker,
  createDeviceIdentityRepository: buildDeviceIdentityRepository = createDeviceIdentityRepository,
  createDeviceRepository: buildDeviceRepository = createDeviceRepository,
  createDeviceReportRepository: buildDeviceReportRepository = createDeviceReportRepository,
  createAgentEventRepository: buildAgentEventRepository = createAgentEventRepository,
  createDailyRefreshRepository: buildDailyRefreshRepository = createDailyRefreshRepository,
  createAgentEventRetentionWorker: buildAgentEventRetentionWorker = createAgentEventRetentionWorker,
  createInfluxEventsRelay: buildInfluxEventsRelay = createInfluxEventsRelay,
  createInfluxEventsReader: buildInfluxEventsReader = createInfluxEventsReader,
  createConfigProjectionWorker: buildConfigProjectionWorker = createConfigProjectionWorker,
  createDeviceConfigFingerprintRepository: buildDeviceConfigFingerprintRepository = createDeviceConfigFingerprintRepository,
  createEnrollmentRepository: buildEnrollmentRepository = createEnrollmentRepository,
  createMtlsAuthenticator: buildMtlsAuthenticator = createMtlsAuthenticator,
  createHealthServer: buildHealthServer = createHealthServer,
  readFile: readFile = readFileSync,
  createEnrollmentCertificateService: buildEnrollmentCertificateService = createEnrollmentCertificateService,
  createCertificateRenewalService: buildCertificateRenewalService = createCertificateRenewalService,
} = {}) {
  const config = loadConfig(environment)
  const tls = config.httpsListener
    ? Object.freeze({
      key: readFile(config.httpsListener.privateKeyFile, 'utf8'),
      cert: readFile(config.httpsListener.certificateFile, 'utf8'),
      ca: readFile(config.httpsListener.caCertificateFile, 'utf8'),
    })
    : null
  const database = createDatabase({ databaseUrl: config.databaseUrl })
  const credentialStore = createCredentialStore({ filePath: config.operatorCredentialsFile })
  const sessionStore = createSessionStore()
  const auditLog = createAuditLog({ databaseUrl: config.databaseUrl })
  const artifactStore = buildArtifactStore({ storageRoot: config.artifactStorageRoot })
  const operationRepository = buildOperationRepository({ databaseUrl: config.databaseUrl })
  const verifyCsrf = ({ session, token } = {}) => Boolean(session && typeof token === 'string'
    && sessionStore && typeof sessionStore.verifyCsrf === 'function'
    && sessionStore.verifyCsrf(session.token, token))
  const leaseExpiryWorker = buildLeaseExpiryWorker({
    operationRepository,
    intervalMilliseconds: config.leaseExpiryWorkerIntervalMilliseconds,
  })
  const deviceIdentityRepository = buildDeviceIdentityRepository({ databaseUrl: config.databaseUrl })
  const deviceRepository = buildDeviceRepository({ databaseUrl: config.databaseUrl })
  const deviceReportRepository = buildDeviceReportRepository({ databaseUrl: config.databaseUrl })
  const agentEventRepository = buildAgentEventRepository({ databaseUrl: config.databaseUrl })
  const dailyRefreshRepository = buildDailyRefreshRepository({ databaseUrl: config.databaseUrl })
  const agentEventRetentionWorker = buildAgentEventRetentionWorker({ agentEventRepository })
  const influxEventsConfig = config.influxEvents
    ? { ...config.influxEvents, token: String(readFile(config.influxEvents.tokenFile, 'utf8')).trim() }
    : null
  const influxEventsRelay = buildInfluxEventsRelay({ config: influxEventsConfig })
  const influxEventsReader = buildInfluxEventsReader({ config: influxEventsConfig })
  const enrollmentRepository = buildEnrollmentRepository({ databaseUrl: config.databaseUrl })
  const deviceConfigFingerprintRepository = buildDeviceConfigFingerprintRepository({ databaseUrl: config.databaseUrl })
  const configChannelRepository = typeof enrollmentRepository.listConfigChannels === 'function'
    ? enrollmentRepository
    : { listConfigChannels: async () => [] }
  const configProjectionWorker = buildConfigProjectionWorker({
    enrollmentRepository: configChannelRepository, fingerprintRepository: deviceConfigFingerprintRepository,
    configPullClient: createConfigPullClient(), auditLog, time: config.configCheckTime,
  })
  const mtlsAuthenticator = buildMtlsAuthenticator({
    mtlsRepository: { authenticate: (input) => enrollmentRepository.authenticateMtls(input) },
  })
  const enrollmentCertificateService = config.enrollmentCa
    ? buildEnrollmentCertificateService({
      caCertificateFile: config.enrollmentCa.certificateFile,
      caPrivateKeyFile: config.enrollmentCa.privateKeyFile,
    })
    : null
  const certificateRenewalService = enrollmentCertificateService
    ? buildCertificateRenewalService({ enrollmentRepository, enrollmentCertificateService })
    : null
  const systemSettings = config.envFile ? createEnvFileStore({ filePath: config.envFile }) : null
  // 75 = relance par le superviseur, 76 = rechargement de dev.env (nouveau
  // port), 0 = arrêt complet propre (le lanceur arrête aussi PostgreSQL).
  const requestRestart = () => { setTimeout(() => process.exit(75), 300) }
  const requestStop = () => { setTimeout(() => process.exit(0), 300) }
  const requestReconfigure = () => { setTimeout(() => process.exit(76), 300) }

  const server = buildHealthServer({
    database, credentialStore, sessionStore, auditLog, operationRepository, deviceRepository, deviceIdentityRepository, deviceReportRepository, agentEventRepository, dailyRefreshRepository, influxEventsRelay, influxEventsReader, artifactStore,
    enrollmentRepository, enrollmentCertificateService, certificateRenewalService, mtlsAuthenticator,
    tls,
    publicBaseUrl: config.publicBaseUrl,
    requestRestart,
    requestStop,
    requestReconfigure,
    systemSettings,
    verifyCsrf,
    systemInfo: {
      port: config.httpPort,
      host: config.httpHost,
      restartSchedule: config.restartSchedule,
      restartTime: config.restartTime,
      publicBaseUrl: config.publicBaseUrl ?? null,
    },
  })

  // Redémarrage périodique : même mécanique que le bouton, donc le superviseur
  // relance sans interrompre PostgreSQL. `unref` pour ne pas retenir le process.
  if (config.restartSchedule !== 'off') {
    const at = nextRestartAt({ schedule: config.restartSchedule, time: config.restartTime, now: Date.now() })
    if (at) {
      const timer = setTimeout(requestRestart, Math.max(1_000, at.getTime() - Date.now()))
      timer.unref?.()
    }
  }

  return Object.freeze({
    config, database, credentialStore, sessionStore, auditLog, artifactStore, operationRepository, leaseExpiryWorker, deviceRepository, deviceIdentityRepository,
    enrollmentRepository, enrollmentCertificateService, certificateRenewalService, mtlsAuthenticator, agentEventRepository, dailyRefreshRepository, agentEventRetentionWorker, influxEventsRelay, influxEventsReader, deviceConfigFingerprintRepository, configProjectionWorker, server,
  })
}

export async function startApplication({
  application,
  host = application.config.httpHost,
  port = application.config.httpPort,
}) {
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      application.server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      application.server.off('error', onError)
      resolve()
    }

    application.server.once('error', onError)
    application.server.once('listening', onListening)
    application.server.listen(port, host)
  })

  await application.leaseExpiryWorker.start()
  await application.agentEventRetentionWorker.start()
  await application.configProjectionWorker.start()
  return application
}

export async function stopApplication({ application }) {
  application.leaseExpiryWorker.stop()
  application.agentEventRetentionWorker.stop()
  application.configProjectionWorker.stop()
  await new Promise((resolve, reject) => {
    application.server.close((error) => error ? reject(error) : resolve())
  })
}
