import { readFileSync } from 'node:fs'
import { loadConfig } from './config.mjs'
import { createEnvFileStore } from './env-file-store.mjs'
import { nextRestartAt } from './restart-schedule.mjs'
import { createAuditLogRepository } from './audit-log-repository.mjs'
import { createArtifactStore } from './artifact-store.mjs'
import { createDeviceIdentityRepository } from './device-identity-repository.mjs'
import { createDeviceRepository } from './device-repository.mjs'
import { createDeviceReportRepository } from './device-report-repository.mjs'
import { createEnrollmentCertificateService } from './enrollment-certificate-service.mjs'
import { createCertificateRenewalService } from './certificate-renewal-service.mjs'
import { createEnrollmentRepository } from './enrollment-repository.mjs'
import { createMtlsAuthenticator } from './mtls-authenticator.mjs'
import { createHealthServer } from './http-server.mjs'
import { createOperatorCredentialStore } from './operator-credential-store.mjs'
import { createOperatorSessionStore } from './operator-session-store.mjs'
import { createLeaseExpiryWorker } from './lease-expiry-worker.mjs'
import { createOperationRepository } from './operation-repository.mjs'
import { createPostgresDatabase } from './postgres-database.mjs'
import { createRebootIntentService } from './reboot-intent-service.mjs'
import { createRebootIntentRepository } from './reboot-intent-repository.mjs'
import { createRebootDedicatedFlow } from './reboot-dedicated-flow.mjs'
import { createRebootRuntimePrerequisites } from './reboot-runtime-prerequisites.mjs'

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
  createEnrollmentRepository: buildEnrollmentRepository = createEnrollmentRepository,
  createMtlsAuthenticator: buildMtlsAuthenticator = createMtlsAuthenticator,
  createHealthServer: buildHealthServer = createHealthServer,
  readFile: readFile = readFileSync,
  createEnrollmentCertificateService: buildEnrollmentCertificateService = createEnrollmentCertificateService,
  createCertificateRenewalService: buildCertificateRenewalService = createCertificateRenewalService,
  createRebootIntentService: buildRebootIntentService = createRebootIntentService,
  createRebootIntentRepository: buildRebootIntentRepository = createRebootIntentRepository,
  createRebootDedicatedFlow: buildRebootDedicatedFlow = createRebootDedicatedFlow,
  createRebootRuntimePrerequisites: buildRebootRuntimePrerequisites = createRebootRuntimePrerequisites,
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
  // Voie reboot dédiée : composée selon MLC_REBOOT_ENABLED (activée par
  // défaut ; MLC_REBOOT_ENABLED=false la coupe). Même activée, elle reste
  // gardée fail-closed par les prérequis runtime R-01/R-02/R-03, évalués au
  // premier usage : une preuve absente produit un refus à code stable, jamais
  // un crash ni un redémarrage non prouvé.
  const rebootIntentRepository = buildRebootIntentRepository({ databaseUrl: config.databaseUrl })
  const rebootIntentService = buildRebootIntentService({ enabled: config.rebootEnabled, repository: rebootIntentRepository })
  // Vérificateur CSRF réel, adossé au store de sessions : le jeton doit
  // appartenir à la session présentée.
  const csrfVerifier = Object.freeze({
    async verify({ sessionId, token } = {}) {
      const ok = Boolean(sessionStore && typeof sessionStore.verifyCsrf === 'function'
        && sessionStore.verifyCsrf(sessionId, token))
      return { ok }
    },
  })
  const verifyCsrf = ({ session, token } = {}) => Boolean(session && typeof token === 'string'
    && sessionStore && typeof sessionStore.verifyCsrf === 'function'
    && sessionStore.verifyCsrf(session.token, token))
  const leaseExpiryWorker = buildLeaseExpiryWorker({
    operationRepository,
    intervalMilliseconds: config.leaseExpiryWorkerIntervalMilliseconds,
  })
  const deviceIdentityRepository = buildDeviceIdentityRepository({ databaseUrl: config.databaseUrl })
  const deviceRepository = buildDeviceRepository({ databaseUrl: config.databaseUrl })
  // Autorisation reboot : l'appareil doit être enrôlé et non révoqué.
  const rebootAuthorization = Object.freeze({
    async verifyDevice({ deviceId } = {}) {
      if (typeof deviceId !== 'string') return false
      try {
        const device = await deviceRepository.findById(deviceId)
        return device?.enrollmentState === 'enrolled'
      } catch { return false }
    },
  })
  // Frontières non hébergées par Centrale : le serveur ne transporte ni
  // n'exécute de reboot. Ces ports refusent explicitement (fail-closed) avec
  // un code stable ; l'exécution appartient à l'agent, sur le Pi.
  const rebootAgentTransport = Object.freeze({
    async deliverReboot() { return Object.freeze({ kind: 'disabled', code: 'transport-disabled' }) },
  })
  const rebootPrivilegedPort = Object.freeze({
    async requestReboot() { return Object.freeze({ kind: 'disabled', code: 'privileged-action-disabled' }) },
  })
  const rebootRuntimePrerequisites = buildRebootRuntimePrerequisites({
    clock: { now: () => new Date() },
    intentRepository: rebootIntentRepository,
    authorization: rebootAuthorization,
  })
  const rebootDedicatedFlow = buildRebootDedicatedFlow({
    enabled: config.rebootEnabled,
    runtimePrerequisites: rebootRuntimePrerequisites,
    clock: { now: () => new Date() },
    intentRepository: rebootIntentRepository,
    intentService: rebootIntentService,
    authorization: rebootAuthorization,
    csrfVerifier,
    agentTransport: rebootAgentTransport,
    privilegedRebootPort: rebootPrivilegedPort,
  })
  const deviceReportRepository = buildDeviceReportRepository({ databaseUrl: config.databaseUrl })
  const enrollmentRepository = buildEnrollmentRepository({ databaseUrl: config.databaseUrl })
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
    database, credentialStore, sessionStore, auditLog, operationRepository, rebootIntentService, rebootDedicatedFlow, deviceRepository, deviceIdentityRepository, deviceReportRepository, artifactStore,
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
    config, database, credentialStore, sessionStore, auditLog, artifactStore, operationRepository, rebootIntentRepository, rebootIntentService, rebootDedicatedFlow, leaseExpiryWorker, deviceRepository, deviceIdentityRepository,
    enrollmentRepository, enrollmentCertificateService, certificateRenewalService, mtlsAuthenticator, server,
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
  return application
}

export async function stopApplication({ application }) {
  application.leaseExpiryWorker.stop()
  await new Promise((resolve, reject) => {
    application.server.close((error) => error ? reject(error) : resolve())
  })
}
