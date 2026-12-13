import test from 'node:test'
import assert from 'node:assert/strict'
import { createApplication, startApplication, stopApplication } from '../src/application.mjs'

test('createApplication relie la configuration PostgreSQL au serveur de santé', async () => {
  let receivedDatabaseUrl
  const database = { ping: async () => true }
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    },
    createDatabase(options) {
      receivedDatabaseUrl = options.databaseUrl
      return database
    },
  })

  assert.equal(receivedDatabaseUrl, 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central')

  await new Promise((resolve) => application.server.listen(0, '127.0.0.1', resolve))
  const { port } = application.server.address()

  try {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ok', database: 'ready' })
  } finally {
    await new Promise((resolve, reject) => application.server.close((error) => error ? reject(error) : resolve()))
  }
})

test('startApplication écoute sur l’hôte et le port demandés puis démarre et arrête le worker', async () => {
  let workerStarted = false
  let workerStopped = false
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    },
    createDatabase() {
      return { ping: async () => true }
    },
    createOperationRepository() {
      return { expireLeases: async () => [] }
    },
    createLeaseExpiryWorker({ operationRepository, intervalMilliseconds }) {
      assert.equal(typeof operationRepository.expireLeases, 'function')
      assert.equal(intervalMilliseconds, 5_000)
      return {
        start: async () => { workerStarted = true },
        stop: () => { workerStopped = true },
      }
    },
  })

  await startApplication({ application, host: '127.0.0.1', port: 0 })
  const address = application.server.address()

  try {
    assert.equal(address.address, '127.0.0.1')
    assert.ok(address.port > 0)
    assert.equal(workerStarted, true)
  } finally {
    await stopApplication({ application })
  }
  assert.equal(workerStopped, true)
})

test('createApplication relie les stores opérateur et le journal PostgreSQL au serveur HTTP', () => {
  let credentialFile
  let auditDatabaseUrl
  let operationDatabaseUrl
  let deviceIdentityDatabaseUrl
  let artifactStorageRoot
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    },
    createDatabase() { return { ping: async () => true } },
    createCredentialStore({ filePath }) { credentialFile = filePath; return { authenticate: async () => false } },
    createSessionStore() { return { create: () => 'token', validate: () => ({ valid: false }), revoke: () => false } },
    createAuditLog({ databaseUrl }) { auditDatabaseUrl = databaseUrl; return { append: async () => {} } },
    createOperationRepository({ databaseUrl }) { operationDatabaseUrl = databaseUrl; return { create: async () => {}, expireLeases: async () => [] } },
    createDeviceIdentityRepository({ databaseUrl }) { deviceIdentityDatabaseUrl = databaseUrl; return { authenticate: async () => null } },
    createArtifactStore({ storageRoot }) { artifactStorageRoot = storageRoot; return { openVerifiedReadStream: async () => {} } },
  })

  assert.equal(credentialFile, 'C:/secrets/mlc-central-operator.json')
  assert.equal(auditDatabaseUrl, 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central')
  assert.equal(operationDatabaseUrl, 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central')
  assert.equal(deviceIdentityDatabaseUrl, 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central')
  assert.equal(artifactStorageRoot, 'C:/data/mlc-central-artifacts')
  assert.ok(application.artifactStore)
  assert.ok(application.server)
})

test('createApplication charge les matières HTTPS externes et les injecte dans le listener mTLS', () => {
  const reads = []
  let receivedTls
  createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/mlc-enrollment-ca.pem',
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/mlc-enrollment-ca-key.pem',
      MLC_HTTPS_SERVER_CERTIFICATE_FILE: 'C:/secrets/mlc-central-server.pem',
      MLC_HTTPS_SERVER_PRIVATE_KEY_FILE: 'C:/secrets/mlc-central-server-key.pem',
    },
    createDatabase() { return { ping: async () => true } },
    readFile(file) { reads.push(file); return `pem:${file}` },
    createHealthServer(options) { receivedTls = options.tls; return { listen() {}, close() {} } },
  })

  assert.deepEqual(reads, [
    'C:/secrets/mlc-central-server-key.pem',
    'C:/secrets/mlc-central-server.pem',
    'C:/secrets/mlc-enrollment-ca.pem',
  ])
  assert.deepEqual(receivedTls, {
    key: 'pem:C:/secrets/mlc-central-server-key.pem',
    cert: 'pem:C:/secrets/mlc-central-server.pem',
    ca: 'pem:C:/secrets/mlc-enrollment-ca.pem',
  })
})

test('createApplication injecte un authentificateur mTLS adossé au repository d enrôlement', async () => {
  let receivedRepository
  let receivedIdentity
  const enrollmentRepository = { authenticateMtls: async (identity) => { receivedIdentity = identity; return null } }
  const authenticator = { authenticate: async () => ({ configured: true, device: null }) }
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    },
    createDatabase() { return { ping: async () => true } },
    createEnrollmentRepository() { return enrollmentRepository },
    createMtlsAuthenticator(options) { receivedRepository = options.mtlsRepository; return authenticator },
  })

  const identity = { serialHex: 'a'.repeat(40), publicKeySha256: 'b'.repeat(64), subjectAltName: 'URI:urn:mlc:device:11111111-1111-4111-8111-111111111111' }
  await receivedRepository.authenticate(identity)
  assert.deepEqual(receivedIdentity, identity)
  assert.equal(application.mtlsAuthenticator, authenticator)
})

test('createApplication injecte le repository et le service de certificats quand une CA externe est configurée', () => {
  let enrollmentDatabaseUrl
  let certificateOptions
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/mlc-enrollment-ca.pem',
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/mlc-enrollment-ca-key.pem',
    },
    createDatabase() { return { ping: async () => true } },
    createEnrollmentRepository({ databaseUrl }) {
      enrollmentDatabaseUrl = databaseUrl
      return { createInvitation: async () => {}, renewCertificate: async () => ({}) }
    },
    createEnrollmentCertificateService(options) { certificateOptions = options; return { issueClientCertificate: async () => {} } },
  })

  assert.equal(enrollmentDatabaseUrl, 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central')
  assert.deepEqual(certificateOptions, {
    caCertificateFile: 'C:/secrets/mlc-enrollment-ca.pem',
    caPrivateKeyFile: 'C:/secrets/mlc-enrollment-ca-key.pem',
  })
  assert.ok(application.enrollmentRepository)
  assert.ok(application.enrollmentCertificateService)
})

test('createApplication compose le service réel de renouvellement lorsque la CA externe est configurée', () => {
  let renewalOptions
  let serverRenewalService
  const enrollmentRepository = { renewCertificate: async () => ({}) }
  const enrollmentCertificateService = { issueClientCertificate: async () => ({}) }
  const certificateRenewalService = { renew: async () => ({}) }
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/mlc-enrollment-ca.pem',
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/mlc-enrollment-ca-key.pem',
    },
    createDatabase() { return { ping: async () => true } },
    createEnrollmentRepository() { return enrollmentRepository },
    createEnrollmentCertificateService() { return enrollmentCertificateService },
    createCertificateRenewalService(options) {
      renewalOptions = options
      return certificateRenewalService
    },
    createHealthServer(options) {
      serverRenewalService = options.certificateRenewalService
      return { listen() {}, close() {} }
    },
  })

  assert.deepEqual(renewalOptions, { enrollmentRepository, enrollmentCertificateService })
  assert.equal(serverRenewalService, certificateRenewalService)
  assert.equal(application.certificateRenewalService, certificateRenewalService)
})

test('createApplication compose le repository d appareils pour les routes d administration', () => {
  let deviceDatabaseUrl
  let serverDeviceRepository
  const deviceRepository = { list: async () => ({ items: [], page: {} }), findById: async () => null, create: async () => ({}) }
  createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    },
    createDatabase() { return { ping: async () => true } },
    createDeviceRepository({ databaseUrl }) { deviceDatabaseUrl = databaseUrl; return deviceRepository },
    createHealthServer(options) { serverDeviceRepository = options.deviceRepository; return { listen() {}, close() {} } },
  })
  assert.equal(deviceDatabaseUrl, 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central')
  assert.equal(serverDeviceRepository, deviceRepository)
})

test('createApplication compose le repository de rapports dans la route mTLS status', () => {
  let receivedDatabaseUrl
  let serverDeviceReportRepository
  const deviceReportRepository = { record: async () => ({}) }
  createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    },
    createDatabase() { return { ping: async () => true } },
    createDeviceReportRepository({ databaseUrl }) { receivedDatabaseUrl = databaseUrl; return deviceReportRepository },
    createHealthServer(options) { serverDeviceReportRepository = options.deviceReportRepository; return { listen() {}, close() {} } },
  })

  assert.equal(receivedDatabaseUrl, 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central')
  assert.equal(serverDeviceReportRepository, deviceReportRepository)
})

test('createApplication compose le relais Influx activé avec son jeton externe', () => {
  let relayConfig
  let serverRelay
  createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@postgres:5432/mlc_central',
      MLC_DEPLOYMENT_TARGET: 'docker-debian',
      MLC_OPERATOR_CREDENTIALS_FILE: '/run/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: '/var/lib/mlc-central/artifacts',
      MLC_INFLUX_EVENTS_ENABLED: 'true',
      MLC_INFLUX_EVENTS_URL: 'http://influxdb:8086',
      MLC_INFLUX_EVENTS_ORG: 'mlc',
      MLC_INFLUX_EVENTS_TOKEN_FILE: '/run/secrets/influx_events_token',
    },
    createDatabase() { return { ping: async () => true } },
    readFile(path) { assert.equal(path, '/run/secrets/influx_events_token'); return ' fixture-token\n' },
    createInfluxEventsRelay({ config }) { relayConfig = config; return { relay: async () => ({ relayed: true }) } },
    createHealthServer(options) { serverRelay = options.influxEventsRelay; return { listen() {}, close() {} } },
  })

  assert.deepEqual(relayConfig, {
    url: 'http://influxdb:8086', org: 'mlc', bucket: 'mlc_agent_events', tokenFile: '/run/secrets/influx_events_token', token: 'fixture-token',
  })
  assert.equal(typeof serverRelay.relay, 'function')
})

test('createApplication ne compose plus aucune voie reboot-intents : seuls les canaux push sont câblés', () => {
  let serverOptions = null
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    },
    createDatabase() { return { ping: async () => true } },
    createHealthServer(options) { serverOptions = options; return { listen() {}, close() {} } },
    // Injections de l'ancienne voie : elles ne doivent plus être lues.
    createRebootIntentService() { throw new Error('voie intents retirée') },
    createRebootDedicatedFlow() { throw new Error('voie intents retirée') },
  })

  assert.ok(serverOptions)
  assert.equal('rebootIntentService' in serverOptions, false)
  assert.equal('rebootDedicatedFlow' in serverOptions, false)
  assert.equal('rebootIntentRepository' in application, false)
  assert.equal('rebootIntentService' in application, false)
  assert.equal('rebootDedicatedFlow' in application, false)
})
