import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperationRepository } from '../src/operation-repository.mjs'

const operation = {
  id: '11111111-1111-4111-8111-111111111111',
  deviceId: '22222222-2222-4222-8222-222222222222',
  adapterKind: 'companion-runtime',
  action: 'install-release',
  artifactId: null,
  idempotencyKey: 'operation-test-key-001',
  requestedBy: 'operator',
}

function operationRow(overrides = {}) {
  return {
    id: operation.id,
    device_id: operation.deviceId,
    adapter_kind: operation.adapterKind,
    action: operation.action,
    artifact_id: operation.artifactId,
    idempotency_key: operation.idempotencyKey,
    state: 'queued',
    lease_owner: null,
    lease_expires_at: null,
    attempt: 0,
    requested_by: operation.requestedBy,
    ...overrides,
  }
}

function createFakeClient(results) {
  const calls = []
  let index = 0
  return {
    calls,
    client: {
      async connect() { calls.push('connect') },
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })
        const next = results[index++] ?? { rows: [] }
        if (next instanceof Error) throw next
        return next
      },
      async end() { calls.push('end') },
    },
  }
}

test('create enregistre une opération queued et son premier événement dans la même transaction', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [operationRow()] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: () => '33333333-3333-4333-8333-333333333333',
  })

  const result = await repository.create(operation)

  assert.deepEqual(result, { ...operation, state: 'queued', leaseOwner: null, leaseExpiresAt: null, attempt: 0, wasCreated: true })
  assert.equal(fake.calls[1].sql, 'BEGIN')
  assert.match(fake.calls[2].sql, /INSERT INTO operations/i)
  assert.match(fake.calls[2].sql, /ON CONFLICT \(idempotency_key\) DO NOTHING/i)
  assert.match(fake.calls[3].sql, /INSERT INTO operation_events/i)
  assert.equal(fake.calls[4].sql, 'COMMIT')
})

test('create marque une reprise idempotente comme non créée sans réécrire l événement queued', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [] },
    { rows: [operationRow()] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
  })

  const result = await repository.create(operation)

  assert.equal(result.wasCreated, false)
  assert.equal(result.id, operation.id)
  assert.equal(fake.calls.filter((call) => typeof call === 'object' && /INSERT INTO operation_events/i.test(call.sql)).length, 0)
})

test('create refuse reboot sur la voie générique avant toute connexion PostgreSQL', async () => {
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.create({ ...operation, action: 'reboot' }),
    /reboot doit utiliser la voie dédiée/,
  )
})

test('claim attribue une seule opération queued avec verrou SKIP LOCKED et lease bornée', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [operationRow({ state: 'claimed', lease_owner: 'agent-a', lease_expires_at: '2030-01-01T00:00:30.000Z', attempt: 1 })] },
    { rows: [{ sequence: 2 }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: () => '44444444-4444-4444-8444-444444444444',
  })

  const result = await repository.claim({ deviceId: operation.deviceId, leaseOwner: 'agent-a', leaseDurationMilliseconds: 30_000 })

  assert.equal(result.state, 'claimed')
  assert.equal(result.leaseOwner, 'agent-a')
  assert.match(fake.calls[2].sql, /FOR UPDATE SKIP LOCKED/i)
  assert.match(fake.calls[2].sql, /lease_expires_at/i)
  assert.deepEqual(fake.calls[2].parameters, [operation.deviceId, 'agent-a', 30_000])
  assert.match(fake.calls[4].sql, /INSERT INTO operation_events/i)
})

test('renewLease prolonge uniquement la lease active de l appareil propriétaire et ajoute un événement', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [operationRow({ state: 'downloading', lease_owner: 'device-222', lease_expires_at: '2030-01-01T00:01:00.000Z', attempt: 1 })] },
    { rows: [{ sequence: 3 }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: () => '66666666-6666-4666-8666-666666666666',
  })

  const result = await repository.renewLease({
    operationId: operation.id,
    deviceId: operation.deviceId,
    leaseOwner: 'device-222',
    leaseDurationMilliseconds: 30_000,
  })

  assert.equal(result.state, 'downloading')
  assert.equal(result.leaseOwner, 'device-222')
  assert.match(fake.calls[2].sql, /UPDATE operations/i)
  assert.match(fake.calls[2].sql, /device_id = \$2/i)
  assert.match(fake.calls[2].sql, /lease_expires_at > now\(\)/i)
  assert.deepEqual(fake.calls[2].parameters, [operation.id, operation.deviceId, 'device-222', 30_000])
  assert.match(fake.calls[4].sql, /INSERT INTO operation_events/i)
})

test('recordAgentEvent exige une lease active du bon appareil, verrouille l’opération et ajoute un événement append-only', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [operationRow({ state: 'downloading', lease_owner: 'device-222', lease_expires_at: '2030-01-01T00:01:00.000Z', attempt: 1 })] },
    { rows: [{ sequence: 3 }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: () => '88888888-8888-4888-8888-888888888888',
  })

  const result = await repository.recordAgentEvent({
    operationId: operation.id,
    deviceId: operation.deviceId,
    leaseOwner: 'device-222',
    phase: 'downloading',
    percent: 25,
    code: 'download.started',
    message: 'Téléchargement démarré',
    observedVersion: '4.0.0',
  })

  assert.deepEqual(result, { operationId: operation.id, sequence: 3 })
  assert.match(fake.calls[2].sql, /FOR UPDATE/i)
  assert.match(fake.calls[2].sql, /device_id = \$2/i)
  assert.match(fake.calls[2].sql, /lease_owner = \$3/i)
  assert.match(fake.calls[2].sql, /lease_expires_at > now\(\)/i)
  assert.match(fake.calls[4].sql, /INSERT INTO operation_events/i)
  assert.deepEqual(fake.calls[4].parameters.slice(3, 7), [
    'operation.agent.reported', 'info', 'Téléchargement démarré',
    { phase: 'downloading', percent: 25, code: 'download.started', observedVersion: '4.0.0' },
  ])
})

test('autorise le téléchargement seulement pour une opération du bon appareil sous lease active et un artefact validé', async () => {
  const artifactRow = {
    operation_id: operation.id,
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', kind: 'companion-runtime', version: '4.0.0',
    sha256: 'c'.repeat(64), byte_size: '1234', validation_state: 'validated', storage_key: 'c'.repeat(64),
  }
  const fake = createFakeClient([
    { rows: [] },
    { rows: [artifactRow] },
    { rows: [{ sequence: 3 }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: () => 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  })

  const result = await repository.authorizeArtifactDownload({
    operationId: operation.id, deviceId: operation.deviceId, leaseOwner: 'device-222',
  })

  assert.deepEqual(result, {
    operationId: operation.id,
    artifact: { id: artifactRow.id, kind: artifactRow.kind, version: artifactRow.version, sha256: artifactRow.sha256, byteSize: 1234, storageKey: artifactRow.storage_key },
  })
  assert.match(fake.calls[2].sql, /JOIN artifacts/i)
  assert.match(fake.calls[2].sql, /validation_state = 'validated'/i)
  assert.match(fake.calls[2].sql, /lease_expires_at > now\(\)/i)
  assert.deepEqual(fake.calls[2].parameters, [operation.id, operation.deviceId, 'device-222'])
  assert.deepEqual(fake.calls[4].parameters.slice(3, 7), [
    'operation.artifact.download.authorized', 'info', 'Téléchargement d’artefact autorisé', { artifactId: artifactRow.id, sha256: artifactRow.sha256 },
  ])
})

test('expireLeases clôture les leases expirées et journalise leur expiration', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [operationRow({ state: 'expired', lease_owner: null, lease_expires_at: null, attempt: 1 })] },
    { rows: [{ sequence: 3 }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: () => '77777777-7777-4777-8777-777777777777',
  })

  const result = await repository.expireLeases()

  assert.equal(result.length, 1)
  assert.equal(result[0].state, 'expired')
  assert.equal(result[0].leaseOwner, null)
  assert.match(fake.calls[2].sql, /FOR UPDATE SKIP LOCKED/i)
  assert.match(fake.calls[2].sql, /state = 'expired'/i)
  assert.match(fake.calls[2].sql, /lease_expires_at <= now\(\)/i)
  assert.match(fake.calls[4].sql, /INSERT INTO operation_events/i)
})

test('resumeExpired crée une nouvelle opération queued liée à la source expirée après décision explicite', async () => {
  const resumedId = '99999999-9999-4999-8999-999999999999'
  const fake = createFakeClient([
    { rows: [] },
    { rows: [operationRow({ state: 'expired', attempt: 1 })] },
    { rows: [] },
    { rows: [operationRow({ id: resumedId, idempotency_key: 'resume-test-key-001', resumed_from_operation_id: operation.id })] },
    { rows: [{ sequence: 3 }] },
    { rows: [] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: (() => {
      const ids = [resumedId, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
      return () => ids.shift()
    })(),
  })

  const result = await repository.resumeExpired({
    id: resumedId,
    sourceOperationId: operation.id,
    idempotencyKey: 'resume-test-key-001',
    requestedBy: 'operator',
    decision: 'confirmed-safe-to-retry',
    evidence: { source: 'operator-inspection', observedAt: '2030-01-01T00:02:00.000Z', summary: 'Le Pi ne signale aucune installation active.' },
  })

  assert.equal(result.wasCreated, true)
  assert.equal(result.id, resumedId)
  assert.equal(result.state, 'queued')
  assert.equal(result.resumedFromOperationId, operation.id)
  assert.match(fake.calls[2].sql, /state = 'expired'/i)
  assert.match(fake.calls[2].sql, /FOR UPDATE/i)
  assert.match(fake.calls[4].sql, /INSERT INTO operations/i)
  assert.match(fake.calls[4].sql, /resumed_from_operation_id/i)
  assert.match(fake.calls[6].sql, /INSERT INTO operation_events/i)
  assert.deepEqual(fake.calls[6].parameters.slice(3, 7), [
    'operation.resume.authorized', 'warning', 'Reprise explicitement autorisée',
    {
      resumedOperationId: resumedId, decision: 'confirmed-safe-to-retry',
      evidence: { source: 'operator-inspection', observedAt: '2030-01-01T00:02:00.000Z', summary: 'Le Pi ne signale aucune installation active.' },
    },
  ])
  assert.match(fake.calls[7].sql, /INSERT INTO operation_events/i)
  assert.equal(fake.calls[7].parameters[3], 'operation.queued')
})

test('resumeExpired refuse une décision ou une preuve hors contrat avant toute connexion', async () => {
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.resumeExpired({
      id: '99999999-9999-4999-8999-999999999999',
      sourceOperationId: operation.id, idempotencyKey: 'resume-test-key-002', requestedBy: 'operator',
      decision: 'automatique', evidence: {},
    }),
    /decision de reprise invalide/,
  )
})

test('resumeExpired ne peut pas rejouer un reboot historique via la voie générique', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
  })

  const result = await repository.resumeExpired({
    id: '99999999-9999-4999-8999-999999999999',
    sourceOperationId: operation.id,
    idempotencyKey: 'resume-test-key-reboot',
    requestedBy: 'operator',
    decision: 'confirmed-safe-to-retry',
    evidence: { source: 'operator-inspection', observedAt: '2030-01-01T00:02:00.000Z', summary: 'Aucune exécution de reboot n est autorisée.' },
  })

  assert.equal(result, null)
  assert.match(fake.calls[2].sql, /action\s*<>\s*'reboot'/i)
  assert.equal(fake.calls.some((call) => typeof call === 'object' && /INSERT INTO operations/i.test(call.sql)), false)
})

test('claim exclut un reboot historique même si une ligne invalide est présente en base', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
  })

  const result = await repository.claim({ deviceId: operation.deviceId, leaseOwner: 'agent-a', leaseDurationMilliseconds: 30_000 })

  assert.equal(result, null)
  assert.match(fake.calls[2].sql, /action\s*<>\s*'reboot'/i)
  assert.equal(fake.calls.some((call) => typeof call === 'object' && /INSERT INTO operation_events/i.test(call.sql)), false)
})

test('transition refuse une transition non autorisée avant toute connexion PostgreSQL', async () => {
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.transition({ operationId: operation.id, leaseOwner: 'agent-a', state: 'queued', message: 'retour interdit', payloadRedacted: {} }),
    /Transition d’opération non autorisée/,
  )
})

test('transition valide une lease active, ajoute un événement et conserve la lease hors état terminal', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [operationRow({ state: 'claimed', lease_owner: 'agent-a', lease_expires_at: '2030-01-01T00:00:30.000Z', attempt: 1 })] },
    { rows: [operationRow({ state: 'downloading', lease_owner: 'agent-a', lease_expires_at: '2030-01-01T00:00:30.000Z', attempt: 1 })] },
    { rows: [{ sequence: 3 }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createOperationRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createId: () => '55555555-5555-4555-8555-555555555555',
  })

  const result = await repository.transition({
    operationId: operation.id,
    leaseOwner: 'agent-a',
    state: 'downloading',
    message: 'Téléchargement commencé',
    payloadRedacted: { percent: 0 },
  })

  assert.equal(result.state, 'downloading')
  assert.match(fake.calls[2].sql, /FOR UPDATE/i)
  assert.match(fake.calls[3].sql, /UPDATE operations/i)
  assert.match(fake.calls[5].sql, /INSERT INTO operation_events/i)
})
