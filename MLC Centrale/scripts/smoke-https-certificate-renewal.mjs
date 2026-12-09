import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID, webcrypto } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import 'reflect-metadata'
import {
  BasicConstraintsExtension,
  DNS,
  KeyUsageFlags,
  KeyUsagesExtension,
  Pkcs10CertificateRequestGenerator,
  SubjectAlternativeNameExtension,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { Client } from 'pg'
import { createApplication } from '../src/application.mjs'
import { createDeviceRepository } from '../src/device-repository.mjs'
import { createEnrollmentCertificateService } from '../src/enrollment-certificate-service.mjs'
import { loadMigrations, runMigrations } from '../src/migration-runner.mjs'

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DAY = 24 * 60 * 60 * 1_000
const adminDatabaseUrl = process.env.MLC_SMOKE_ADMIN_DATABASE_URL
if (typeof adminDatabaseUrl !== 'string' || adminDatabaseUrl.length === 0) {
  throw new Error('MLC_SMOKE_ADMIN_DATABASE_URL est requis.')
}

cryptoProvider.set(webcrypto)

const databaseName = `mlc_https_renewal_smoke_${randomUUID().replaceAll('-', '')}`
const databaseUrl = new URL(adminDatabaseUrl)
databaseUrl.pathname = `/${databaseName}`
const deviceId = randomUUID()
const devicePublicId = `https-renewal-smoke-${randomUUID()}`
const temporaryDirectory = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-https-renewal-smoke-'))
const admin = new Client({ connectionString: adminDatabaseUrl })
let databaseCreated = false
let server

function quoteIdentifier(identifier) {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) {
    throw new Error('Identifiant PostgreSQL généré invalide.')
  }
  return `"${identifier}"`
}

function pem(label, data) {
  const encoded = Buffer.from(data).toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN ${label}-----\n${encoded}\n-----END ${label}-----\n`
}

async function createCsr() {
  const keys = await createEd25519KeyPair()
  const csr = await Pkcs10CertificateRequestGenerator.create({
    name: `CN=mlc-agent-${deviceId}`,
    keys,
    signingAlgorithm: ED25519,
  }, webcrypto)
  return {
    csrPem: csr.toString('pem'),
    privateKeyPem: keys.privateKeyPem,
  }
}

async function createEd25519KeyPair() {
  const nodeKeys = generateKeyPairSync('ed25519')
  return {
    publicKey: await webcrypto.subtle.importKey(
      'spki',
      nodeKeys.publicKey.export({ type: 'spki', format: 'der' }),
      ED25519,
      true,
      ['verify'],
    ),
    privateKey: await webcrypto.subtle.importKey(
      'pkcs8',
      nodeKeys.privateKey.export({ type: 'pkcs8', format: 'der' }),
      ED25519,
      true,
      ['sign'],
    ),
    privateKeyPem: nodeKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

async function createTlsMaterials() {
  const now = new Date()
  const caKeys = await createEd25519KeyPair()
  const serverKeys = await createEd25519KeyPair()
  const caCertificate = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC HTTPS Renewal Smoke CA',
    keys: caKeys,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + 365 * DAY),
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  }, webcrypto)
  const serverCertificate = await X509CertificateGenerator.create({
    serialNumber: randomBytes(20).toString('hex'),
    subject: 'CN=localhost',
    issuer: caCertificate.subject,
    publicKey: serverKeys.publicKey,
    signingKey: caKeys.privateKey,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + DAY),
    extensions: [
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new SubjectAlternativeNameExtension([{ type: DNS, value: 'localhost' }]),
    ],
  }, webcrypto)
  return {
    caCertificatePem: caCertificate.toString('pem'),
    caPrivateKeyPem: caKeys.privateKeyPem,
    serverCertificatePem: serverCertificate.toString('pem'),
    serverPrivateKeyPem: serverKeys.privateKeyPem,
  }
}

async function writeMaterials(materials) {
  const files = {
    caCertificateFile: path.join(temporaryDirectory, 'ca.pem'),
    caPrivateKeyFile: path.join(temporaryDirectory, 'ca-key.pem'),
    serverCertificateFile: path.join(temporaryDirectory, 'server.pem'),
    serverPrivateKeyFile: path.join(temporaryDirectory, 'server-key.pem'),
    operatorCredentialsFile: path.join(temporaryDirectory, 'operator.json'),
  }
  await Promise.all([
    writeFile(files.caCertificateFile, materials.caCertificatePem, { mode: 0o600 }),
    writeFile(files.caPrivateKeyFile, materials.caPrivateKeyPem, { mode: 0o600 }),
    writeFile(files.serverCertificateFile, materials.serverCertificatePem, { mode: 0o600 }),
    writeFile(files.serverPrivateKeyFile, materials.serverPrivateKeyPem, { mode: 0o600 }),
    writeFile(files.operatorCredentialsFile, '{}\n', { mode: 0o600 }),
  ])
  return files
}

async function queryDatabase(sql, parameters = []) {
  const client = new Client({ connectionString: databaseUrl.toString() })
  try {
    await client.connect()
    return await client.query(sql, parameters)
  } finally {
    await client.end()
  }
}

async function request({ port, certificatePem, privateKeyPem, path: requestPath, method = 'GET', body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const serialized = body === undefined ? null : JSON.stringify(body)
    const request = https.request({
      host: '127.0.0.1',
      port,
      servername: 'localhost',
      path: requestPath,
      method,
      ca: tlsMaterials.caCertificatePem,
      cert: certificatePem,
      key: privateKeyPem,
      rejectUnauthorized: true,
      headers: serialized === null ? headers : {
        ...headers,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(serialized),
      },
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ statusCode: response.statusCode, body: text.length === 0 ? null : JSON.parse(text) })
      })
    })
    request.once('error', reject)
    if (serialized !== null) request.write(serialized)
    request.end()
  })
}

const tlsMaterials = await createTlsMaterials()

try {
  await admin.connect()
  await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`)
  databaseCreated = true

  const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
  const migrationResult = await runMigrations({ databaseUrl: databaseUrl.toString(), migrations })
  assert.deepEqual(migrationResult.applied, migrations.map(({ name }) => name))

  const files = await writeMaterials(tlsMaterials)
  const initialKeyPair = await createCsr()
  const renewalKeyPair = await createCsr()
  const initialIssuer = createEnrollmentCertificateService({
    caCertificateFile: files.caCertificateFile,
    caPrivateKeyFile: files.caPrivateKeyFile,
  })
  const initialCertificate = await initialIssuer.issueClientCertificate({
    deviceId,
    csrPem: initialKeyPair.csrPem,
  })

  const deviceRepository = createDeviceRepository({ databaseUrl: databaseUrl.toString() })
  await deviceRepository.create({
    id: deviceId,
    devicePublicId,
    displayName: 'Smoke HTTPS renouvellement mTLS',
    enrollmentState: 'enrolled',
    reportedVersions: {},
  })
  const initialCertificateId = randomUUID()
  await queryDatabase(
    `INSERT INTO device_certificates (
      id, device_id, serial_hex, public_key_sha256, subject_alt_name, not_before, not_after, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
    [
      initialCertificateId, deviceId, initialCertificate.serialHex, initialCertificate.publicKeySha256,
      initialCertificate.subjectAltName, initialCertificate.notBefore, initialCertificate.notAfter,
    ],
  )

  const artifactStorageRoot = path.join(temporaryDirectory, 'artifacts')
  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: databaseUrl.toString(),
      MLC_OPERATOR_CREDENTIALS_FILE: files.operatorCredentialsFile,
      MLC_ARTIFACT_STORAGE_ROOT: artifactStorageRoot,
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: files.caCertificateFile,
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: files.caPrivateKeyFile,
      MLC_HTTPS_SERVER_CERTIFICATE_FILE: files.serverCertificateFile,
      MLC_HTTPS_SERVER_PRIVATE_KEY_FILE: files.serverPrivateKeyFile,
    },
  })
  server = application.server
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const { port } = server.address()

  const renewed = await request({
    port,
    certificatePem: initialCertificate.certificatePem,
    privateKeyPem: initialKeyPair.privateKeyPem,
    path: '/api/agent/v1/certificates/renew',
    method: 'POST',
    body: { csrPem: renewalKeyPair.csrPem },
  })
  assert.equal(renewed.statusCode, 201)
  assert.equal(renewed.body.subjectAltName, `URI:urn:mlc:device:${deviceId}`)
  assert.notEqual(renewed.body.serialHex, initialCertificate.serialHex)
  assert.equal(typeof renewed.body.certificateId, 'string')
  assert.equal(renewed.body.caCertificatePem, tlsMaterials.caCertificatePem)

  const certificates = await queryDatabase(
    `SELECT id, serial_hex, revoked_at IS NULL AS active, replaced_by_certificate_id
     FROM device_certificates
     WHERE device_id = $1
     ORDER BY id`,
    [deviceId],
  )
  assert.equal(certificates.rowCount, 2)
  const previous = certificates.rows.find(({ id }) => id === initialCertificateId)
  const current = certificates.rows.find(({ id }) => id === renewed.body.certificateId)
  assert.deepEqual(previous, {
    id: initialCertificateId,
    serial_hex: initialCertificate.serialHex,
    active: false,
    replaced_by_certificate_id: renewed.body.certificateId,
  })
  assert.deepEqual(current, {
    id: renewed.body.certificateId,
    serial_hex: renewed.body.serialHex,
    active: true,
    replaced_by_certificate_id: null,
  })

  const oldCertificateRequest = await request({
    port,
    certificatePem: initialCertificate.certificatePem,
    privateKeyPem: initialKeyPair.privateKeyPem,
    path: '/api/agent/v1/mtls/identity',
  })
  assert.equal(oldCertificateRequest.statusCode, 401)
  assert.deepEqual(oldCertificateRequest.body, { error: 'mtls_requis' })

  const renewedCertificateRequest = await request({
    port,
    certificatePem: renewed.body.certificatePem,
    privateKeyPem: renewalKeyPair.privateKeyPem,
    path: '/api/agent/v1/mtls/identity',
  })
  assert.equal(renewedCertificateRequest.statusCode, 200)
  assert.deepEqual(renewedCertificateRequest.body, {
    deviceId,
    devicePublicId,
  })

  const administratorSessionToken = application.sessionStore.create({
    login: 'https-smoke-operator',
    role: 'administrator',
  })
  const revocation = await request({
    port,
    path: `/api/devices/${deviceId}/enrollment-revocations`,
    method: 'POST',
    headers: { Cookie: `mlc_operator_session=${administratorSessionToken}` },
    body: { reason: 'device-retired' },
  })
  assert.equal(revocation.statusCode, 204)
  assert.equal(revocation.body, null)

  const revokedDevice = await queryDatabase(
    'SELECT enrollment_state, revoked_at IS NOT NULL AS revoked FROM devices WHERE id = $1',
    [deviceId],
  )
  assert.deepEqual(revokedDevice.rows, [{ enrollment_state: 'revoked', revoked: true }])
  const revokedCertificate = await queryDatabase(
    'SELECT id, revoked_at IS NULL AS active, revocation_reason FROM device_certificates WHERE id = $1',
    [renewed.body.certificateId],
  )
  assert.deepEqual(revokedCertificate.rows, [{
    id: renewed.body.certificateId,
    active: false,
    revocation_reason: 'device-retired',
  }])

  const revokedCertificateRequest = await request({
    port,
    certificatePem: renewed.body.certificatePem,
    privateKeyPem: renewalKeyPair.privateKeyPem,
    path: '/api/agent/v1/mtls/identity',
  })
  assert.equal(revokedCertificateRequest.statusCode, 401)
  assert.deepEqual(revokedCertificateRequest.body, { error: 'mtls_requis' })

  const audit = await queryDatabase(
    `SELECT action, object_id, result, metadata_redacted
     FROM audit_log
     WHERE action = 'device.certificate.renewed' AND object_id = $1`,
    [renewed.body.certificateId],
  )
  assert.equal(audit.rowCount, 1)
  assert.equal(audit.rows[0].result, 'success')
  assert.equal(audit.rows[0].metadata_redacted.deviceId, deviceId)
  assert.doesNotMatch(JSON.stringify(audit.rows[0].metadata_redacted), /csr|private|pem/i)

  const revocationAudit = await queryDatabase(
    `SELECT actor_id, action, object_id, result, metadata_redacted
     FROM audit_log
     WHERE action = 'device.enrollment.revoked' AND object_id = $1`,
    [deviceId],
  )
  assert.equal(revocationAudit.rowCount, 1)
  assert.equal(revocationAudit.rows[0].actor_id, 'https-smoke-operator')
  assert.equal(revocationAudit.rows[0].result, 'success')
  assert.deepEqual(revocationAudit.rows[0].metadata_redacted, { reason: 'device-retired' })
  assert.doesNotMatch(JSON.stringify(revocationAudit.rows[0].metadata_redacted), /csr|private|pem|token/i)

  console.log(`HTTPS_CERTIFICATE_RENEWAL_SMOKE=OK renewed=201 old_certificate_rejected=401 renewed_certificate_accepted=200 operator_revocation=204 revoked_certificate_rejected=401 database=${databaseName}`)
} finally {
  if (server) {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
  if (databaseCreated) {
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [databaseName],
    )
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)}`)
    const remaining = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])
    assert.equal(remaining.rowCount, 0)
  }
  await admin.end()
  await rm(temporaryDirectory, { recursive: true, force: true })
}
