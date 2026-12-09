import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { createDeviceRepository } from '../src/device-repository.mjs'
import { createEnrollmentRepository } from '../src/enrollment-repository.mjs'
import { loadMigrations, runMigrations } from '../src/migration-runner.mjs'

const adminDatabaseUrl = process.env.MLC_SMOKE_ADMIN_DATABASE_URL
if (typeof adminDatabaseUrl !== 'string' || adminDatabaseUrl.length === 0) {
  throw new Error('MLC_SMOKE_ADMIN_DATABASE_URL est requis.')
}

const databaseName = `mlc_renewal_smoke_${randomUUID().replaceAll('-', '')}`
const databaseUrl = new URL(adminDatabaseUrl)
databaseUrl.pathname = `/${databaseName}`

function quoteIdentifier(identifier) {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) {
    throw new Error('Identifiant PostgreSQL généré invalide.')
  }
  return `"${identifier}"`
}

function hex(bytes = 16) {
  return randomBytes(bytes).toString('hex')
}

function certificateInput(deviceId) {
  return {
    id: randomUUID(),
    serialHex: hex(),
    publicKeySha256: hex(32),
    subjectAltName: `URI:urn:mlc:device:${deviceId}`,
    notBefore: new Date(Date.now() - 60_000).toISOString(),
    notAfter: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
  }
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

async function seedActiveCertificate({ deviceId, certificate }) {
  await queryDatabase(
    `INSERT INTO device_certificates (
      id, device_id, serial_hex, public_key_sha256, subject_alt_name,
      not_before, not_after, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
    [
      certificate.id, deviceId, certificate.serialHex, certificate.publicKeySha256,
      certificate.subjectAltName, certificate.notBefore, certificate.notAfter,
    ],
  )
}

const admin = new Client({ connectionString: adminDatabaseUrl })
let databaseCreated = false

try {
  await admin.connect()
  await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`)
  databaseCreated = true

  const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
  const migrationResult = await runMigrations({ databaseUrl: databaseUrl.toString(), migrations })
  assert.deepEqual(migrationResult.applied, migrations.map(({ name }) => name))

  const deviceRepository = createDeviceRepository({ databaseUrl: databaseUrl.toString() })
  const enrollmentRepository = createEnrollmentRepository({ databaseUrl: databaseUrl.toString() })

  const successDeviceId = randomUUID()
  await deviceRepository.create({
    id: successDeviceId,
    devicePublicId: `renewal-success-${randomUUID()}`,
    displayName: 'Smoke renouvellement succès',
    enrollmentState: 'enrolled',
    reportedVersions: {},
  })
  const previousCertificate = certificateInput(successDeviceId)
  const renewedCertificate = certificateInput(successDeviceId)
  await seedActiveCertificate({ deviceId: successDeviceId, certificate: previousCertificate })

  const renewed = await enrollmentRepository.renewCertificate({
    deviceId: successDeviceId,
    csrPem: 'csr-smoke-renewal-success',
    actorId: 'smoke-certificate-renewal',
    issueCertificate: async ({ deviceId, csrPem }) => {
      assert.equal(deviceId, successDeviceId)
      assert.equal(csrPem, 'csr-smoke-renewal-success')
      return renewedCertificate
    },
  })
  assert.deepEqual({
    ...renewed,
    notBefore: renewed.notBefore.toISOString(),
    notAfter: renewed.notAfter.toISOString(),
  }, { ...renewedCertificate, deviceId: successDeviceId })

  const successCertificates = await queryDatabase(
    `SELECT id, revoked_at IS NULL AS active, replaced_by_certificate_id
     FROM device_certificates
     WHERE device_id = $1
     ORDER BY id`,
    [successDeviceId],
  )
  assert.equal(successCertificates.rowCount, 2)
  const previousRow = successCertificates.rows.find(({ id }) => id === previousCertificate.id)
  const renewedRow = successCertificates.rows.find(({ id }) => id === renewedCertificate.id)
  assert.deepEqual(previousRow, {
    id: previousCertificate.id,
    active: false,
    replaced_by_certificate_id: renewedCertificate.id,
  })
  assert.deepEqual(renewedRow, {
    id: renewedCertificate.id,
    active: true,
    replaced_by_certificate_id: null,
  })
  const successAudit = await queryDatabase(
    `SELECT action, object_id, result, metadata_redacted
     FROM audit_log
     WHERE action = 'device.certificate.renewed' AND object_id = $1`,
    [renewedCertificate.id],
  )
  assert.equal(successAudit.rowCount, 1)
  assert.equal(successAudit.rows[0].result, 'success')
  assert.equal(successAudit.rows[0].metadata_redacted.deviceId, successDeviceId)
  assert.equal(successAudit.rows[0].metadata_redacted.previousCertificateId, previousCertificate.id)
  assert.doesNotMatch(JSON.stringify(successAudit.rows[0].metadata_redacted), /csr|private|pem/i)

  const failureDeviceId = randomUUID()
  await deviceRepository.create({
    id: failureDeviceId,
    devicePublicId: `renewal-failure-${randomUUID()}`,
    displayName: 'Smoke renouvellement rollback',
    enrollmentState: 'enrolled',
    reportedVersions: {},
  })
  const failureCertificate = certificateInput(failureDeviceId)
  await seedActiveCertificate({ deviceId: failureDeviceId, certificate: failureCertificate })

  await assert.rejects(
    enrollmentRepository.renewCertificate({
      deviceId: failureDeviceId,
      csrPem: 'csr-smoke-renewal-failure',
      actorId: 'smoke-certificate-renewal',
      issueCertificate: async () => { throw new Error('signature smoke indisponible') },
    }),
    /signature smoke indisponible/,
  )

  const failureCertificates = await queryDatabase(
    `SELECT id, revoked_at IS NULL AS active, replaced_by_certificate_id
     FROM device_certificates
     WHERE device_id = $1`,
    [failureDeviceId],
  )
  assert.deepEqual(failureCertificates.rows, [{
    id: failureCertificate.id,
    active: true,
    replaced_by_certificate_id: null,
  }])
  const failureAudit = await queryDatabase(
    "SELECT count(*)::int AS count FROM audit_log WHERE action = 'device.certificate.renewed' AND metadata_redacted ->> 'deviceId' = $1",
    [failureDeviceId],
  )
  assert.deepEqual(failureAudit.rows, [{ count: 0 }])

  console.log(`CERTIFICATE_RENEWAL_SMOKE=OK success_old_revoked=true success_new_active=true rollback_old_active=true database=${databaseName}`)
} finally {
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
}
