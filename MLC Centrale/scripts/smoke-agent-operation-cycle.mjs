import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { createAuditLogRepository } from '../src/audit-log-repository.mjs'
import { createArtifactRepository } from '../src/artifact-repository.mjs'
import { createArtifactStore } from '../src/artifact-store.mjs'
import { createDeviceIdentityRepository } from '../src/device-identity-repository.mjs'
import { createDeviceRepository } from '../src/device-repository.mjs'
import { createHealthServer } from '../src/http-server.mjs'
import { createLeaseExpiryWorker } from '../src/lease-expiry-worker.mjs'
import { runMigrations } from '../src/migration-runner.mjs'
import { createOperationRepository } from '../src/operation-repository.mjs'
import { createPostgresDatabase } from '../src/postgres-database.mjs'

const databaseUrl = process.env.MLC_SMOKE_DATABASE_URL
if (typeof databaseUrl !== 'string' || databaseUrl.length === 0) {
  throw new Error('MLC_SMOKE_DATABASE_URL est requis.')
}

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const migrationsDirectory = path.join(rootDirectory, 'migrations')
const deviceId = randomUUID()
const operationId = randomUUID()
const artifactId = randomUUID()
const devicePublicId = `smoke-agent-${randomUUID()}`

async function loadMigrations(directory) {
  const names = (await readdir(directory))
    .filter((name) => /^[0-9]{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort()
  return names.map((name) => ({ name, sql: readFileSync(path.join(directory, name), 'utf8') }))
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const { port } = server.address()
  return `http://127.0.0.1:${port}`
}

async function close(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
}

function agentHeaders(token) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'X-MLC-Device-Id': devicePublicId,
  }
}

async function queryDatabase(sql, parameters = []) {
  const client = new Client({ connectionString: databaseUrl })
  try {
    await client.connect()
    return await client.query(sql, parameters)
  } finally {
    await client.end()
  }
}

async function waitForExpiredOperation() {
  const deadline = Date.now() + 2_000
  while (Date.now() < deadline) {
    const result = await queryDatabase(
      'SELECT state, attempt, lease_owner, lease_expires_at FROM operations WHERE id = $1',
      [operationId],
    )
    if (result.rows[0]?.state === 'expired') return result
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Le worker d’expiration n’a pas clôturé la lease dans le délai attendu.')
}

const migrations = await loadMigrations(migrationsDirectory)
const migrationResult = await runMigrations({ databaseUrl, migrations })
assert.deepEqual(migrationResult.applied, migrations.map(({ name }) => name))

const database = createPostgresDatabase({ databaseUrl })
const artifactStorageRoot = await mkdtemp(path.join(os.tmpdir(), 'mlc-central-smoke-artifacts-'))
const artifactStore = createArtifactStore({ storageRoot: artifactStorageRoot })
const artifactRepository = createArtifactRepository({ databaseUrl })
const deviceRepository = createDeviceRepository({ databaseUrl })
const auditLog = createAuditLogRepository({ databaseUrl })
const deviceIdentityRepository = createDeviceIdentityRepository({ databaseUrl })
const operationRepository = createOperationRepository({ databaseUrl })

const device = await deviceRepository.create({
  id: deviceId,
  devicePublicId,
  displayName: 'Agent smoke transactionnel',
  enrollmentState: 'enrolled',
  reportedVersions: {},
})
const { token } = await deviceIdentityRepository.issue({ deviceId: device.id })
const artifactSourcePath = path.join(artifactStorageRoot, 'companion-runtime-smoke.tar')
const artifactBytes = Buffer.from('mlc centrale controlled distribution smoke artifact\n', 'utf8')
await writeFile(artifactSourcePath, artifactBytes, { mode: 0o600 })
const storedArtifact = await artifactStore.importFile({ sourcePath: artifactSourcePath })
const artifact = await artifactRepository.register({
  id: artifactId,
  kind: 'companion-runtime',
  version: 'smoke-1.0.0',
  sha256: storedArtifact.sha256,
  byteSize: storedArtifact.byteSize,
  sourceUriOrProvenance: 'smoke-local-artifact',
  validationState: 'validated',
  storageKey: storedArtifact.storageKey,
})
await operationRepository.create({
  id: operationId,
  deviceId: device.id,
  adapterKind: 'companion-runtime',
  action: 'install-release',
  artifactId: artifact.id,
  idempotencyKey: `smoke-claim-${operationId}`,
  requestedBy: 'smoke',
})

const server = createHealthServer({
  database,
  operationRepository,
  deviceIdentityRepository,
  artifactStore,
  auditLog,
  sessionStore: {
    validate: (token) => token === 'smoke-session'
      ? { valid: true, login: 'smoke-operator', role: 'administrator' }
      : { valid: false },
  },
})

try {
  const baseUrl = await listen(server)
  const poll = () => fetch(`${baseUrl}/api/agent/v1/poll`, {
    method: 'POST',
    headers: agentHeaders(token),
    body: JSON.stringify({ waitMs: 0 }),
  })
  const responses = await Promise.all([poll(), poll()])
  const statuses = responses.map((response) => response.status).sort((a, b) => a - b)
  assert.deepEqual(statuses, [200, 204])

  const taskResponse = responses.find((response) => response.status === 200)
  const task = await taskResponse.json()
  assert.deepEqual(Object.keys(task).sort(), ['action', 'adapter', 'lease', 'operationId'])
  assert.equal(task.operationId, operationId)
  assert.equal(task.adapter, 'companion-runtime')
  assert.equal(task.action, 'install-release')
  assert.equal(typeof task.lease.expiresAt, 'string')
  assert.equal(Number.isNaN(Date.parse(task.lease.expiresAt)), false)

  const download = await fetch(`${baseUrl}/api/agent/v1/operations/${operationId}/artifact`, {
    headers: agentHeaders(token),
  })
  assert.equal(download.status, 200, await download.clone().text())
  assert.equal(download.headers.get('content-type'), 'application/octet-stream')
  assert.equal(download.headers.get('content-length'), String(artifactBytes.length))
  assert.equal(download.headers.get('x-mlc-artifact-sha256'), artifact.sha256)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), artifactBytes)

  const event = await fetch(`${baseUrl}/api/agent/v1/operations/${operationId}/events`, {
    method: 'POST',
    headers: agentHeaders(token),
    body: JSON.stringify({
      phase: 'downloading',
      percent: 25,
      code: 'download.started',
      message: 'Téléchargement de test démarré',
      observedVersion: 'smoke-1.0.0',
    }),
  })
  assert.equal(event.status, 202)
  assert.equal((await event.json()).operationId, operationId)

  const renewal = await fetch(`${baseUrl}/api/agent/v1/operations/${operationId}/lease`, {
    method: 'POST',
    headers: agentHeaders(token),
    body: '{}',
  })
  assert.equal(renewal.status, 200)
  assert.equal((await renewal.json()).operationId, operationId)

  const expiryWorker = createLeaseExpiryWorker({
    operationRepository,
    intervalMilliseconds: 20,
    onError: (error) => { throw error },
  })
  await expiryWorker.start()
  try {
    await queryDatabase(
      "UPDATE operations SET lease_expires_at = now() - interval '1 millisecond' WHERE id = $1",
      [operationId],
    )
    const operationResult = await waitForExpiredOperation()
    assert.deepEqual(operationResult.rows, [{ state: 'expired', attempt: 1, lease_owner: null, lease_expires_at: null }])
  } finally {
    expiryWorker.stop()
  }

  const resumeResponse = await fetch(`${baseUrl}/api/operations/${operationId}/resume`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'mlc_operator_session=smoke-session',
      'Idempotency-Key': `smoke-resume-${operationId}`,
    },
    body: JSON.stringify({
      decision: 'confirmed-safe-to-retry',
      evidence: {
        source: 'operator-inspection',
        observedAt: new Date().toISOString(),
        summary: 'Aucune installation active observée avant reprise.',
      },
    }),
  })
  assert.equal(resumeResponse.status, 201)
  const resumedOperation = await resumeResponse.json()
  assert.equal(resumedOperation.resumedFromOperationId, operationId)
  assert.equal(resumedOperation.state, 'queued')

  const resumedPoll = await poll()
  assert.equal(resumedPoll.status, 200)
  assert.equal((await resumedPoll.json()).operationId, resumedOperation.id)

  const resumedOperationResult = await queryDatabase(
    'SELECT state, attempt, resumed_from_operation_id FROM operations WHERE id = $1',
    [resumedOperation.id],
  )
  assert.deepEqual(resumedOperationResult.rows, [{ state: 'claimed', attempt: 1, resumed_from_operation_id: operationId }])

  const eventsResult = await queryDatabase(
    'SELECT event_type FROM operation_events WHERE operation_id = $1 ORDER BY sequence ASC',
    [operationId],
  )
  const eventTypes = eventsResult.rows.map(({ event_type: eventType }) => eventType)
  assert.deepEqual(eventTypes, [
    'operation.queued',
    'operation.claimed',
    'operation.artifact.download.authorized',
    'operation.agent.reported',
    'operation.lease.renewed',
    'operation.lease.expired',
    'operation.resume.authorized',
  ])
  const resumedEventsResult = await queryDatabase(
    'SELECT event_type FROM operation_events WHERE operation_id = $1 ORDER BY sequence ASC',
    [resumedOperation.id],
  )
  assert.deepEqual(resumedEventsResult.rows.map(({ event_type: eventType }) => eventType), [
    'operation.queued',
    'operation.claimed',
  ])
  const auditResult = await queryDatabase(
    "SELECT action, object_id, result FROM audit_log WHERE action = 'operation.resume'",
  )
  assert.deepEqual(auditResult.rows, [{ action: 'operation.resume', object_id: operationId, result: 'success' }])

  console.log(`AGENT_OPERATION_SMOKE=OK polls=${statuses.join(',')} worker=expired resume=claimed events=${eventTypes.join(',')}`)
} finally {
  await close(server)
  await rm(artifactStorageRoot, { recursive: true, force: true })
}
