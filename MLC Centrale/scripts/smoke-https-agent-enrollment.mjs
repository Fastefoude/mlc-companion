import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID, webcrypto } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import 'reflect-metadata'
import {
  BasicConstraintsExtension,
  DNS,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { Client } from 'pg'
import { createApplication } from '../src/application.mjs'
import { createDeviceRepository } from '../src/device-repository.mjs'
import { loadMigrations, runMigrations } from '../src/migration-runner.mjs'
import { createEnrollmentClient } from '../../ServerCOM/mlc-agent/src/enrollment-client.mjs'
import { persistEnrolledIdentity } from '../../ServerCOM/mlc-agent/src/identity-store.mjs'

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DAY = 24 * 60 * 60 * 1_000
const IDENTITY_PATH = '/var/lib/mlc-agent/identity'
const adminDatabaseUrl = process.env.MLC_SMOKE_ADMIN_DATABASE_URL
if (typeof adminDatabaseUrl !== 'string' || adminDatabaseUrl.length === 0) {
  throw new Error('MLC_SMOKE_ADMIN_DATABASE_URL est requis.')
}
cryptoProvider.set(webcrypto)

function quoteIdentifier(identifier) {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) throw new Error('Identifiant PostgreSQL généré invalide.')
  return `"${identifier}"`
}

function pem(label, data) {
  const encoded = Buffer.from(data).toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN ${label}-----\n${encoded}\n-----END ${label}-----\n`
}

async function createKeys() {
  const nodeKeys = generateKeyPairSync('ed25519')
  return {
    publicKey: await webcrypto.subtle.importKey(
      'spki', nodeKeys.publicKey.export({ type: 'spki', format: 'der' }), ED25519, true, ['verify'],
    ),
    privateKey: await webcrypto.subtle.importKey(
      'pkcs8', nodeKeys.privateKey.export({ type: 'pkcs8', format: 'der' }), ED25519, true, ['sign'],
    ),
    privateKeyPem: nodeKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

async function createTlsMaterials() {
  const now = new Date()
  const caKeys = await createKeys()
  const serverKeys = await createKeys()
  const ca = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC Agent Enrollment Smoke CA',
    keys: caKeys,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + 365 * DAY),
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  }, webcrypto)
  const server = await X509CertificateGenerator.create({
    serialNumber: randomBytes(20).toString('hex'),
    subject: 'CN=localhost',
    issuer: ca.subject,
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
    caCertificatePem: ca.toString('pem'),
    caPrivateKeyPem: caKeys.privateKeyPem,
    serverCertificatePem: server.toString('pem'),
    serverPrivateKeyPem: serverKeys.privateKeyPem,
  }
}

function temporaryFilesystem(root) {
  const map = (value) => {
    if (typeof value !== 'string' || !value.startsWith('/var/lib/mlc-agent/')) throw new Error('Chemin fixture agent invalide.')
    return path.join(root, value.slice('/var/lib/mlc-agent/'.length))
  }
  return Object.freeze({
    map,
    mkdir: (value, options) => mkdir(map(value), options),
    writeFile: (value, contents, options) => writeFile(map(value), contents, options),
    rename: (from, to) => import('node:fs/promises').then(({ rename }) => rename(map(from), map(to))),
    rm: (value, options) => rm(map(value), options),
  })
}

async function request({ port, ca, path: requestPath, method, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const serialized = body === undefined ? null : JSON.stringify(body)
    const requestHeaders = serialized === null ? headers : {
      ...headers,
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(serialized),
    }
    const request = https.request({
      host: '127.0.0.1',
      servername: 'localhost',
      port,
      path: requestPath,
      method,
      ca,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.3',
      headers: requestHeaders,
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.once('error', reject)
      response.once('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ statusCode: response.statusCode, body: text.length === 0 ? null : JSON.parse(text) })
      })
    })
    request.once('error', reject)
    if (serialized !== null) request.write(serialized)
    request.end()
  })
}

const databaseName = `mlc_agent_enrollment_smoke_${randomUUID().replaceAll('-', '')}`
const databaseUrl = new URL(adminDatabaseUrl)
databaseUrl.pathname = `/${databaseName}`
const temporaryDirectory = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-agent-enrollment-smoke-'))
const admin = new Client({ connectionString: adminDatabaseUrl })
let databaseCreated = false
let server

try {
  await admin.connect()
  await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`)
  databaseCreated = true
  const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
  const result = await runMigrations({ databaseUrl: databaseUrl.toString(), migrations })
  assert.deepEqual(result.applied, migrations.map(({ name }) => name))

  const tls = await createTlsMaterials()
  const files = {
    caCertificateFile: path.join(temporaryDirectory, 'ca.pem'),
    caPrivateKeyFile: path.join(temporaryDirectory, 'ca-key.pem'),
    serverCertificateFile: path.join(temporaryDirectory, 'server.pem'),
    serverPrivateKeyFile: path.join(temporaryDirectory, 'server-key.pem'),
    operatorCredentialsFile: path.join(temporaryDirectory, 'operator.json'),
    bootstrapFile: path.join(temporaryDirectory, 'bootstrap.json'),
  }
  await mkdir(path.join(temporaryDirectory, 'identity-root'), { recursive: true })
  await Promise.all([
    writeFile(files.caCertificateFile, tls.caCertificatePem, { mode: 0o600 }),
    writeFile(files.caPrivateKeyFile, tls.caPrivateKeyPem, { mode: 0o600 }),
    writeFile(files.serverCertificateFile, tls.serverCertificatePem, { mode: 0o600 }),
    writeFile(files.serverPrivateKeyFile, tls.serverPrivateKeyPem, { mode: 0o600 }),
    writeFile(files.operatorCredentialsFile, '{}\n', { mode: 0o600 }),
    writeFile(files.bootstrapFile, '{}\n', { mode: 0o600 }),
  ])

  const deviceId = randomUUID()
  await createDeviceRepository({ databaseUrl: databaseUrl.toString() }).create({
    id: deviceId,
    devicePublicId: `agent-enrollment-smoke-${randomUUID()}`,
    displayName: 'Smoke enrôlement HTTPS agent',
    enrollmentState: 'pending',
    reportedVersions: {},
  })

  const application = createApplication({
    environment: {
      MLC_DATABASE_URL: databaseUrl.toString(),
      MLC_OPERATOR_CREDENTIALS_FILE: files.operatorCredentialsFile,
      MLC_ARTIFACT_STORAGE_ROOT: path.join(temporaryDirectory, 'artifacts'),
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
  const sessionToken = application.sessionStore.create({ login: 'agent-enrollment-smoke', role: 'administrator' })
  const invitation = await request({
    port,
    ca: tls.caCertificatePem,
    path: `/api/devices/${deviceId}/enrollment-invitations`,
    method: 'POST',
    headers: { cookie: `mlc_operator_session=${encodeURIComponent(sessionToken)}`, 'idempotency-key': `agent-enrollment-${randomUUID()}` },
    body: {},
  })
  assert.equal(invitation.statusCode, 201)
  assert.equal(typeof invitation.body.bootstrapToken, 'string')

  const bootstrap = Object.freeze({
    formatVersion: 1,
    token: invitation.body.bootstrapToken,
    central: Object.freeze({ baseUrl: `https://localhost:${port}` }),
    enrollmentCa: Object.freeze({ certificatePem: tls.caCertificatePem }),
  })
  const identityFilesystem = temporaryFilesystem(path.join(temporaryDirectory, 'identity-root'))
  const client = createEnrollmentClient({
    loadBootstrapInvitation: () => bootstrap,
    persistEnrolledIdentity: (input) => persistEnrolledIdentity({ ...input, filesystem: identityFilesystem, identityDirectory: IDENTITY_PATH, createId: () => 'smoke' }),
    removeBootstrapInvitation: () => unlink(files.bootstrapFile),
  })
  const enrolled = await client.enroll()
  assert.deepEqual(enrolled, { identityDirectory: IDENTITY_PATH })
  assert.deepEqual((await readdir(identityFilesystem.map(IDENTITY_PATH))).sort(), ['ca-certificate.pem', 'client-certificate.pem', 'private-key.pem'])
  await assert.rejects(readFile(files.bootstrapFile, 'utf8'), { code: 'ENOENT' })

  const check = new Client({ connectionString: databaseUrl.toString() })
  try {
    await check.connect()
    const device = await check.query('SELECT enrollment_state FROM devices WHERE id = $1', [deviceId])
    assert.deepEqual(device.rows, [{ enrollment_state: 'enrolled' }])
    const certificates = await check.query('SELECT count(*)::int AS count FROM device_certificates WHERE device_id = $1', [deviceId])
    assert.deepEqual(certificates.rows, [{ count: 1 }])
    const consumed = await check.query('SELECT consumed_at IS NOT NULL AS consumed FROM device_enrollment_invitations WHERE device_id = $1', [deviceId])
    assert.deepEqual(consumed.rows, [{ consumed: true }])
  } finally {
    await check.end()
  }

  console.log('HTTPS_AGENT_ENROLLMENT_SMOKE=OK invitation=201 state=enrolled certificates=1 identity_published=true bootstrap_removed=true')
} finally {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  if (databaseCreated) {
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName])
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)}`)
    const remaining = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])
    assert.equal(remaining.rowCount, 0)
  }
  await admin.end()
  await rm(temporaryDirectory, { recursive: true, force: true })
}
