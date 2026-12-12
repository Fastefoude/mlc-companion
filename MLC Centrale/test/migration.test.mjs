import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const migrationUrl = new URL('../migrations/001_initial_schema.sql', import.meta.url)
const deviceIdentityMigrationUrl = new URL('../migrations/002_device_credentials.sql', import.meta.url)
const leaseExpiryMigrationUrl = new URL('../migrations/003_operation_lease_expiry_index.sql', import.meta.url)
const operationResumeMigrationUrl = new URL('../migrations/004_operation_resume_link.sql', import.meta.url)
const enrollmentMigrationUrl = new URL('../migrations/005_device_enrollment.sql', import.meta.url)
const enrollmentIdempotencyMigrationUrl = new URL('../migrations/006_enrollment_invitation_idempotency.sql', import.meta.url)
const deviceReportsMigrationUrl = new URL('../migrations/009_device_reports.sql', import.meta.url)
const agentEventsMigrationUrl = new URL('../migrations/013_agent_events.sql', import.meta.url)
const deviceConfigFingerprintsMigrationUrl = new URL('../migrations/014_device_config_fingerprints.sql', import.meta.url)

test('la migration initiale définit les tables centrales et l’unicité des opérations actives par appareil', async () => {
  const sql = await readFile(migrationUrl, 'utf8')

  for (const table of [
    'devices',
    'artifacts',
    'operations',
    'operation_events',
    'campaigns',
    'campaign_targets',
    'audit_log',
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}\\b`, 'i'))
  }

  assert.match(sql, /CREATE UNIQUE INDEX operations_one_active_per_device/i)
  assert.match(sql, /WHERE state IN \('queued', 'claimed', 'downloading', 'verifying', 'installing', 'restarting', 'verifying-result'\)/i)
})

test('la migration identité agent conserve seulement un hash révocable lié à un appareil', async () => {
  const sql = await readFile(deviceIdentityMigrationUrl, 'utf8')

  assert.match(sql, /CREATE TABLE device_credentials/i)
  assert.match(sql, /device_id UUID PRIMARY KEY REFERENCES devices\(id\) ON DELETE CASCADE/i)
  assert.match(sql, /token_hash CHAR\(64\) NOT NULL UNIQUE/i)
  assert.match(sql, /revoked_at TIMESTAMPTZ/i)
})

test('la migration lease ajoute un index partiel pour l’expiration des opérations actives', async () => {
  const sql = await readFile(leaseExpiryMigrationUrl, 'utf8')

  assert.match(sql, /CREATE INDEX operations_active_lease_expiry_idx/i)
  assert.match(sql, /lease_expires_at/i)
  assert.match(sql, /WHERE lease_expires_at IS NOT NULL/i)
  assert.match(sql, /state NOT IN \('done', 'failed', 'cancelled', 'expired'\)/i)
})

test('la migration d’enrôlement impose invitations hashées et certificats actifs liés à un appareil', async () => {
  const sql = await readFile(enrollmentMigrationUrl, 'utf8')

  assert.match(sql, /CREATE TABLE device_enrollment_invitations/i)
  assert.match(sql, /token_hash CHAR\(64\) NOT NULL UNIQUE/i)
  assert.match(sql, /CHECK \(consumed_at IS NULL OR consumed_at >= created_at\)/i)
  assert.match(sql, /CREATE UNIQUE INDEX device_enrollment_invitations_one_open_per_device/i)
  assert.match(sql, /CREATE TABLE device_certificates/i)
  assert.match(sql, /serial_hex TEXT NOT NULL UNIQUE/i)
  assert.match(sql, /public_key_sha256 CHAR\(64\) NOT NULL UNIQUE/i)
  assert.match(sql, /subject_alt_name TEXT NOT NULL/i)
  assert.match(sql, /CREATE UNIQUE INDEX device_certificates_one_active_per_device/i)
  assert.match(sql, /enrollment_state IN \('pending', 'enrolled', 'revoked'\)/i)
})
test('la migration d idempotence protège une invitation opérateur sans stocker le bootstrap brut', async () => {
  const sql = await readFile(enrollmentIdempotencyMigrationUrl, 'utf8')

  assert.match(sql, /ADD COLUMN idempotency_key TEXT/i)
  assert.match(sql, /CREATE UNIQUE INDEX device_enrollment_invitations_idempotency_idx/i)
  assert.match(sql, /ON device_enrollment_invitations \(device_id, created_by, idempotency_key\)/i)
  assert.match(sql, /WHERE idempotency_key IS NOT NULL/i)
})

test('la migration de reprise relie une nouvelle opération à son expiration source', async () => {
  const sql = await readFile(operationResumeMigrationUrl, 'utf8')

  assert.match(sql, /ALTER TABLE operations\s+ADD COLUMN resumed_from_operation_id UUID REFERENCES operations\(id\)/i)
  assert.match(sql, /CREATE INDEX operations_resumed_from_operation_idx/i)
})

test('la migration des rapports conserve l historique JSONB lié à l appareil avec un index chronologique', async () => {
  const sql = await readFile(deviceReportsMigrationUrl, 'utf8')

  assert.match(sql, /CREATE TABLE device_reports/i)
  assert.match(sql, /device_id UUID NOT NULL REFERENCES devices\(id\) ON DELETE CASCADE/i)
  assert.match(sql, /collected_at TIMESTAMPTZ NOT NULL/i)
  assert.match(sql, /report JSONB NOT NULL/i)
  assert.match(sql, /CREATE INDEX device_reports_device_collected_at_idx/i)
})

test('la migration événements agent garde un tampon expurgé, idempotent et chronologique', async () => {
  const sql = await readFile(agentEventsMigrationUrl, 'utf8')
  assert.match(sql, /BEGIN;/i)
  assert.match(sql, /CREATE TABLE agent_events/i)
  assert.match(sql, /UNIQUE \(device_id, event_id\)/i)
  assert.match(sql, /payload JSONB NOT NULL/i)
  assert.match(sql, /received_at TIMESTAMPTZ NOT NULL DEFAULT now\(\)/i)
  assert.match(sql, /CREATE INDEX agent_events_device_occurred_at_idx ON agent_events \(device_id, occurred_at DESC\)/i)
  assert.match(sql, /reboot_executed/i)
  assert.match(sql, /COMMIT;/i)
})

test('la migration des empreintes ne conserve que le sha256 par appareil', async () => {
  const sql = await readFile(deviceConfigFingerprintsMigrationUrl, 'utf8')
  assert.match(sql, /CREATE TABLE device_config_fingerprints/i)
  assert.match(sql, /device_id UUID PRIMARY KEY REFERENCES devices\(id\) ON DELETE CASCADE/i)
  assert.match(sql, /projection_sha256 CHAR\(64\) NOT NULL/i)
  assert.match(sql, /pulled_at TIMESTAMPTZ NOT NULL/i)
  assert.doesNotMatch(sql, /JSONB|projection\s+TEXT|configuration/i)
})

