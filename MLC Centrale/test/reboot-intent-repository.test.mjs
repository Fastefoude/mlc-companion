import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRebootIntentRepository } from '../src/reboot-intent-repository.mjs'
import { createRebootDedicatedFlow } from '../src/reboot-dedicated-flow.mjs'

const INTENT_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_A = '22222222-2222-4222-8222-222222222222'
const DEVICE_B = '33333333-3333-4333-8333-333333333333'

function fakeClient(results) {
  const calls = []
  let index = 0
  return { calls, client: {
    async connect() { calls.push('connect') },
    async query(sql, parameters = []) { calls.push({ sql, parameters }); return results[index++] ?? { rows: [] } },
    async end() { calls.push('end') },
  } }
}

test('confirm persiste intention, cibles et opérations reboot dans une transaction atomique avec TTL non renouvelable', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [{ intent_id: INTENT_ID, requested_by: 'administrator', state: 'draft', target_digest: 'a'.repeat(64), confirmed_at: null, expires_at: null }] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [{ intent_id: INTENT_ID, state: 'accepted' }] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  const result = await repository.confirm({ intentId: INTENT_ID, actor: 'administrator', idempotencyKey: 'confirm-1', confirmedAt: '2030-01-01T00:00:00.000Z', expiresAt: '2030-01-01T00:05:00.000Z', targetDigest: 'a'.repeat(64), targets: [
    { deviceId: DEVICE_A, devicePublicId: 'pi-a', displayName: 'Pi A', bootId: 'boot-a', operationId: '44444444-4444-4444-8444-444444444444', executionNonce: '55555555-5555-4555-8555-555555555555' },
    { deviceId: DEVICE_B, devicePublicId: 'pi-b', displayName: 'Pi B', bootId: 'boot-b', operationId: '66666666-6666-4666-8666-666666666666', executionNonce: '77777777-7777-4777-8777-777777777777' },
  ] })
  assert.equal(result.state, 'accepted')
  assert.equal(fake.calls[1].sql, 'BEGIN')
  assert.match(fake.calls[2].sql, /FOR UPDATE/i)
  assert.match(fake.calls[3].sql, /UPDATE reboot_intents/i)
  assert.match(fake.calls[4].sql, /INSERT INTO operations/i)
  assert.match(fake.calls[5].sql, /UPDATE reboot_intent_targets/i)
  assert.match(fake.calls[8].sql, /SELECT intent_id, state FROM reboot_intents/i)
  assert.equal(fake.calls.at(-2).sql, 'COMMIT')
})

test('claim refuse le reboot expiré et libère les cibles TTL élargies avant le comptage global', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.equal(await repository.claim({ deviceId: DEVICE_A, now: new Date('2030-01-01T00:00:00.000Z') }), null)
  // calls: connect, BEGIN, gate(2), cleanup(3), count(4), candidate(5), COMMIT, end
  assert.match(fake.calls[3].sql, /SET state = 'expired'/i)
  assert.match(fake.calls[3].sql, /state IN \('queued', 'claimed', 'dispatched', 'unconfirmed', 'execution-unknown'\)/i)
  assert.match(fake.calls[3].sql, /intent\.expires_at <= \$1/i)
  assert.match(fake.calls[4].sql, /COUNT\(\*\)::int AS active_count/i)
  assert.match(fake.calls[5].sql, /expires_at > \$2/i)
  assert.equal(fake.calls.at(-2).sql, 'COMMIT')
})

test('recordBootEvidence confirme seulement un bootId différent après dispatch et ne révèle jamais le nonce', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [{ intent_id: INTENT_ID, device_id: DEVICE_A, pre_boot_id: 'boot-before', state: 'dispatched' }] }, { rows: [] }, { rows: [{ intent_id: INTENT_ID, state: 'accepted' }] }, { rows: [] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  const result = await repository.recordBootEvidence({ deviceId: DEVICE_A, operationId: '44444444-4444-4444-8444-444444444444', bootId: 'boot-after', bootedAt: '2030-01-01T00:01:00.000Z' })
  assert.equal(result.state, 'confirmed')
  assert.match(fake.calls[3].sql, /pre_boot_id IS DISTINCT FROM \$3/i)
  assert.match(fake.calls[3].sql, /observed_boot_id/i)
  assert.doesNotMatch(JSON.stringify(fake.calls), /executionNonce/)
})

test('recordBootEvidence refuse par requête atomique une preuve postérieure au TTL métier', async () => {
  const fake = fakeClient([{ rows: [] }, { rows: [] }, { rows: [] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.equal(await repository.recordBootEvidence({ deviceId: DEVICE_A, operationId: '44444444-4444-4444-8444-444444444444', bootId: 'boot-after', bootedAt: '2030-02-01T00:00:00.000Z' }), null)
  assert.match(fake.calls[2].sql, /JOIN reboot_intents intent/i)
  assert.match(fake.calls[2].sql, /intent\.expires_at > now\(\)/i)
  assert.match(fake.calls[2].sql, /intent\.confirmed_at <= \$3/i)
  assert.match(fake.calls[2].sql, /\$3 < intent\.expires_at/i)
})

test('le flux dédié compose le repository PostgreSQL réel pour livrer une enveloppe reboot fermée', async () => {
  const OPERATION_ID = '44444444-4444-4444-8444-444444444444'
  const fake = fakeClient([{ rows: [] }, { rows: [{ singleton: true }] }, { rows: [] }, { rows: [{ active_count: 0 }] }, {
    rows: [{ intent_id: INTENT_ID, device_id: DEVICE_A, operation_id: OPERATION_ID, execution_nonce: 'A'.repeat(32), target_digest: 'a'.repeat(64), expires_at: '2030-01-01T00:05:00.000Z' }],
  }, { rows: [] }, { rows: [] }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  const flow = createRebootDedicatedFlow({
    enabled: true,
    runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true },
    clock: { now: () => new Date('2030-01-01T00:00:00.000Z') },
    intentRepository: repository,
    authorization: { async verifyDevice({ deviceId }) { return deviceId === DEVICE_A } },
    csrfVerifier: { async verify() { return { ok: true } } },
    agentTransport: { async deliverReboot() { return { kind: 'claimed', operationId: OPERATION_ID } } },
    privilegedRebootPort: { async requestReboot() { return { kind: 'accepted' } } },
  })

  assert.deepEqual(await flow.poll({ deviceId: DEVICE_A }), {
    operationId: OPERATION_ID,
    lease: { expiresAt: '2030-01-01T00:05:00.000Z' },
    adapter: 'companion-runtime',
    action: 'reboot',
    reboot: { intentId: INTENT_ID, deviceId: DEVICE_A, executionNonce: 'A'.repeat(32), expiresAt: '2030-01-01T00:05:00.000Z', targetDigest: 'a'.repeat(64) },
  })
  assert.match(fake.calls[5].sql, /execution_nonce/i)
  assert.match(fake.calls[5].sql, /expires_at > \$2/i)
})

function resolveFake(rows) {
  return fakeClient([{ rows: [] }, { rows }, { rows: [] }])
}

test('resolveTargets accepte un appareil enrôlé non archivé avec une baseline bootId', async () => {
  const fake = resolveFake([{ id: DEVICE_A, device_public_id: 'pi-a', display_name: 'Pi A', enrollment_state: 'enrolled', archived_at: null, pre_boot_id: 'boot-avant' }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.deepEqual(await repository.resolveTargets([DEVICE_A]), [
    { deviceId: DEVICE_A, devicePublicId: 'pi-a', displayName: 'Pi A', status: 'ready', bootId: 'boot-avant' },
  ])
})

test('resolveTargets refuse un appareil révoqué', async () => {
  const fake = resolveFake([{ id: DEVICE_A, device_public_id: 'pi-a', display_name: 'Pi A', enrollment_state: 'revoked', archived_at: null, pre_boot_id: 'boot-avant' }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.deepEqual(await repository.resolveTargets([DEVICE_A]), [
    { deviceId: DEVICE_A, status: 'rejected', code: 'unknown-or-inactive-device' },
  ])
})

test('resolveTargets refuse un appareil enrôlé mais archivé', async () => {
  const fake = resolveFake([{ id: DEVICE_A, device_public_id: 'pi-a', display_name: 'Pi A', enrollment_state: 'enrolled', archived_at: '2029-12-31T00:00:00.000Z', pre_boot_id: 'boot-avant' }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.deepEqual(await repository.resolveTargets([DEVICE_A]), [
    { deviceId: DEVICE_A, status: 'rejected', code: 'unknown-or-inactive-device' },
  ])
})

test('resolveTargets refuse un appareil en attente d enrôlement', async () => {
  const fake = resolveFake([{ id: DEVICE_A, device_public_id: 'pi-a', display_name: 'Pi A', enrollment_state: 'pending', archived_at: null, pre_boot_id: 'boot-avant' }])
  const repository = createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: () => fake.client })
  assert.deepEqual(await repository.resolveTargets([DEVICE_A]), [
    { deviceId: DEVICE_A, status: 'rejected', code: 'unknown-or-inactive-device' },
  ])
})

test('la contrainte de migration n autorise que pending/enrolled/revoked et archived_at est une colonne', () => {
  const enrollment = readFileSync(new URL('../migrations/005_device_enrollment.sql', import.meta.url), 'utf8')
  const archive = readFileSync(new URL('../migrations/008_device_archive.sql', import.meta.url), 'utf8')
  const constraint = /CHECK \(enrollment_state IN \(([^)]*)\)\)/.exec(enrollment)
  assert.ok(constraint, 'contrainte devices_enrollment_state_check absente')
  const allowed = constraint[1].split(',').map((value) => value.trim().replaceAll("'", '')).sort()
  assert.deepEqual(allowed, ['enrolled', 'pending', 'revoked'])
  assert.equal(allowed.includes('active'), false)
  assert.match(archive, /ADD COLUMN archived_at TIMESTAMPTZ/i)
})
