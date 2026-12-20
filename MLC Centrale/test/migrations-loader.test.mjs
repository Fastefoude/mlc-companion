import test from 'node:test'
import assert from 'node:assert/strict'
import { loadMigrations } from '../src/migration-runner.mjs'

const migrationsDirectory = new URL('../migrations/', import.meta.url)

test('loadMigrations charge les fichiers SQL dans l’ordre lexical', async () => {
  const migrations = await loadMigrations(migrationsDirectory)

  assert.deepEqual(migrations.map(({ name }) => name), [
    '001_initial_schema.sql',
    '002_device_credentials.sql',
    '003_operation_lease_expiry_index.sql',
    '004_operation_resume_link.sql',
    '005_device_enrollment.sql',
    '006_enrollment_invitation_idempotency.sql',
    '007_device_creation_idempotency.sql',
    '008_device_archive.sql',
    '009_device_reports.sql',
    '010_reboot_intents.sql',
    '011_device_reboot_channels.sql',
    '012_reboot_intents_drop.sql',
    '013_agent_events.sql',
    '014_device_config_fingerprints.sql',
    '015_agent_events_realtime_variables.sql',
    '016_daily_variable_refreshes.sql',
  ])
  assert.match(migrations[0].sql, /CREATE TABLE devices/i)
  assert.match(migrations[1].sql, /CREATE TABLE device_credentials/i)
  assert.match(migrations[2].sql, /CREATE INDEX operations_active_lease_expiry_idx/i)
  assert.match(migrations[3].sql, /ALTER TABLE operations\s+ADD COLUMN resumed_from_operation_id/i)
  assert.match(migrations[4].sql, /CREATE TABLE device_enrollment_invitations/i)
  assert.match(migrations[5].sql, /CREATE UNIQUE INDEX device_enrollment_invitations_idempotency_idx/i)
  assert.match(migrations[9].sql, /CREATE TABLE reboot_intents/i)
  assert.match(migrations[9].sql, /CREATE TABLE reboot_dispatch_gate/i)
  assert.match(migrations[11].sql, /DROP TABLE IF EXISTS reboot_intent_targets/i)
  assert.match(migrations[11].sql, /DROP TABLE IF EXISTS reboot_intents/i)
  assert.match(migrations[12].sql, /CREATE TABLE agent_events/i)
  assert.match(migrations[13].sql, /CREATE TABLE device_config_fingerprints/i)
})
