import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { mapDeviceRow } from './device-repository.mjs'

const STATES = new Set([
  'queued', 'claimed', 'downloading', 'verifying', 'installing',
  'restarting', 'verifying-result', 'done', 'failed', 'cancelled', 'expired',
])
const TERMINAL_STATES = new Set(['done', 'failed', 'cancelled', 'expired'])
const TRANSITIONS = new Map([
  ['queued', new Set(['claimed', 'cancelled'])],
  ['claimed', new Set(['downloading', 'failed', 'cancelled', 'expired'])],
  ['downloading', new Set(['verifying', 'failed', 'expired'])],
  ['verifying', new Set(['installing', 'failed', 'expired'])],
  ['installing', new Set(['restarting', 'failed', 'expired'])],
  ['restarting', new Set(['verifying-result', 'failed', 'expired'])],
  ['verifying-result', new Set(['done', 'failed', 'expired'])],
])

function requireBoundedString(value, field, maximum = 160) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} doit contenir entre 1 et ${maximum} caractères.`)
  }
}

function requireObject(value, field) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${field} doit être un objet.`)
  }
}

function normalizeOperation(input) {
  requireBoundedString(input.id, 'id', 36)
  requireBoundedString(input.deviceId, 'deviceId', 36)
  requireBoundedString(input.adapterKind, 'adapterKind', 96)
  requireBoundedString(input.action, 'action', 96)
  // Un reboot est une action privilégiée : la voie générique ne peut jamais
  // créer l'ordre, même si une route HTTP future oublie de le filtrer.
  if (input.action === 'reboot') throw new Error('reboot doit utiliser la voie dédiée.')
  requireBoundedString(input.idempotencyKey, 'idempotencyKey', 160)
  requireBoundedString(input.requestedBy, 'requestedBy', 160)
  if (input.artifactId !== null && input.artifactId !== undefined) requireBoundedString(input.artifactId, 'artifactId', 36)
  return {
    id: input.id,
    deviceId: input.deviceId,
    adapterKind: input.adapterKind,
    action: input.action,
    artifactId: input.artifactId ?? null,
    idempotencyKey: input.idempotencyKey,
    requestedBy: input.requestedBy,
  }
}

function mapOperation(row) {
  if (!row) return null
  const operation = {
    id: row.id,
    deviceId: row.device_id,
    adapterKind: row.adapter_kind,
    action: row.action,
    artifactId: row.artifact_id,
    idempotencyKey: row.idempotency_key,
    state: row.state,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    attempt: row.attempt,
    requestedBy: row.requested_by,
  }
  if (Object.hasOwn(row, 'resumed_from_operation_id')) {
    operation.resumedFromOperationId = row.resumed_from_operation_id
  }
  return operation
}

function mapDownloadableArtifact(row) {
  const byteSize = typeof row.byte_size === 'number' ? row.byte_size : Number(row.byte_size)
  if (!Number.isSafeInteger(byteSize) || byteSize < 1) throw new Error('byte_size PostgreSQL invalide.')
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    sha256: row.sha256,
    byteSize,
    storageKey: row.storage_key,
  }
}

function normalizeResumeEvidence(evidence) {
  requireObject(evidence, 'evidence')
  const keys = Object.keys(evidence).sort()
  if (keys.join(',') !== 'observedAt,source,summary') {
    throw new Error('evidence de reprise invalide.')
  }
  requireBoundedString(evidence.source, 'evidence.source', 64)
  requireBoundedString(evidence.observedAt, 'evidence.observedAt', 64)
  requireBoundedString(evidence.summary, 'evidence.summary', 512)
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(evidence.source) || Number.isNaN(Date.parse(evidence.observedAt))) {
    throw new Error('evidence de reprise invalide.')
  }
  return { source: evidence.source, observedAt: evidence.observedAt, summary: evidence.summary }
}

function normalizeResume(input) {
  requireBoundedString(input.id, 'id', 36)
  requireBoundedString(input.sourceOperationId, 'sourceOperationId', 36)
  requireBoundedString(input.idempotencyKey, 'idempotencyKey', 160)
  requireBoundedString(input.requestedBy, 'requestedBy', 160)
  if (input.decision !== 'confirmed-safe-to-retry') {
    throw new Error('decision de reprise invalide.')
  }
  return {
    id: input.id,
    sourceOperationId: input.sourceOperationId,
    idempotencyKey: input.idempotencyKey,
    requestedBy: input.requestedBy,
    decision: input.decision,
    evidence: normalizeResumeEvidence(input.evidence),
  }
}

function isActiveOperationConflict(error) {
  return error?.code === '23505' && error?.constraint === 'operations_one_active_per_device'
}

async function nextEventSequence(client, operationId) {
  const result = await client.query(
    'SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM operation_events WHERE operation_id = $1',
    [operationId],
  )
  return result.rows[0]?.sequence
}

async function appendEvent(client, { id, operationId, sequence, eventType, severity, message, payloadRedacted }) {
  await client.query(
    `INSERT INTO operation_events (
      id, operation_id, sequence, event_type, severity, message, payload_redacted, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
    [id, operationId, sequence, eventType, severity, message, payloadRedacted],
  )
}

/**
 * Met en `cancelled` toutes les opérations actives d'un appareil dans la
 * transaction appelante : leases libérées, `finished_at` posé, motif stable
 * dans `failure_code`, événement `operation.cancelled` par opération. Les
 * lignes sont verrouillées (`FOR UPDATE`) pour sérialiser avec un agent qui
 * réclamerait en parallèle. Ne gère ni la suppression ni l'archivage : c'est
 * à l'appelant de composer l'opération finale dans la même transaction.
 */
async function cancelActiveOperations(client, { deviceId, reason, createId }) {
  const active = await client.query(
    `SELECT id, state
     FROM operations
     WHERE device_id = $1
       AND state NOT IN ('done', 'failed', 'cancelled', 'expired')
     FOR UPDATE`,
    [deviceId],
  )
  const cancelled = []
  for (const row of active.rows) {
    await client.query(
      `UPDATE operations
       SET state = 'cancelled',
           finished_at = now(),
           lease_owner = NULL,
           lease_expires_at = NULL,
           failure_code = $2
       WHERE id = $1`,
      [row.id, reason],
    )
    const sequence = await nextEventSequence(client, row.id)
    await appendEvent(client, {
      id: createId(), operationId: row.id, sequence,
      eventType: 'operation.cancelled', severity: 'warning',
      message: 'Opération annulée', payloadRedacted: { reason, previousState: row.state },
    })
    cancelled.push({ id: row.id, previousState: row.state })
  }
  const pendingCancelled = cancelled.filter((operation) => operation.previousState === 'queued').length
  return {
    cancelled,
    pendingCancelled,
    inProgressAborted: cancelled.length - pendingCancelled,
  }
}

export function createOperationRepository({
  databaseUrl,
  createClient = (options) => new Client(options),
  createId = randomUUID,
}) {
  async function withTransaction(work) {
    const client = createClient({ connectionString: databaseUrl })
    try {
      await client.connect()
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        // La connexion peut avoir échoué avant l'ouverture de la transaction.
      }
      throw error
    } finally {
      await client.end()
    }
  }

  async function withClient(work) {
    const client = createClient({ connectionString: databaseUrl })
    try {
      await client.connect()
      return await work(client)
    } finally {
      await client.end()
    }
  }

  return Object.freeze({
    async list({ deviceId, state, limit, offset }) {
      if ((deviceId !== undefined && (typeof deviceId !== 'string' || deviceId.length !== 36))
        || (state !== undefined && (!STATES.has(state)))
        || !Number.isInteger(limit) || limit < 1 || limit > 100
        || !Number.isInteger(offset) || offset < 0) throw new Error('Filtre administratif invalide.')
      const clauses = []
      const parameters = []
      if (deviceId !== undefined) { parameters.push(deviceId); clauses.push(`device_id = $${parameters.length}`) }
      if (state !== undefined) { parameters.push(state); clauses.push(`state = $${parameters.length}`) }
      parameters.push(limit, offset)
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT id, device_id, adapter_kind, action, artifact_id, idempotency_key, state,
                  lease_owner, lease_expires_at, attempt, requested_by, COUNT(*) OVER() AS total_count
           FROM operations ${where}
           ORDER BY requested_at DESC, id DESC
           LIMIT $${parameters.length - 1} OFFSET $${parameters.length}`,
          parameters,
        )
        const total = result.rows[0] ? Number(result.rows[0].total_count) : 0
        return { items: result.rows.map(mapOperation), page: { limit, offset, total } }
      })
    },

    async create(input) {
      const operation = normalizeOperation(input)
      try {
        return await withTransaction(async (client) => {
          const inserted = await client.query(
            `INSERT INTO operations (
              id, device_id, adapter_kind, action, artifact_id, idempotency_key,
              state, requested_by, requested_at
            ) VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, now())
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                      state, lease_owner, lease_expires_at, attempt, requested_by`,
            [
              operation.id, operation.deviceId, operation.adapterKind, operation.action,
              operation.artifactId, operation.idempotencyKey, operation.requestedBy,
            ],
          )

          if (inserted.rows[0]) {
            await appendEvent(client, {
              id: createId(), operationId: operation.id, sequence: 1,
              eventType: 'operation.queued', severity: 'info', message: 'Opération créée',
              payloadRedacted: { adapterKind: operation.adapterKind, action: operation.action },
            })
            return { ...mapOperation(inserted.rows[0]), wasCreated: true }
          }

          const existing = await client.query(
            `SELECT id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                    state, lease_owner, lease_expires_at, attempt, requested_by
             FROM operations WHERE idempotency_key = $1 FOR UPDATE`,
            [operation.idempotencyKey],
          )
          if (!existing.rows[0]) throw new Error('Création idempotente incohérente.')
          return { ...mapOperation(existing.rows[0]), wasCreated: false }
        })
      } catch (error) {
        if (isActiveOperationConflict(error)) {
          throw new Error('Une opération active existe déjà pour cet appareil.')
        }
        throw error
      }
    },

    async resumeExpired(input) {
      const resume = normalizeResume(input)
      try {
        return await withTransaction(async (client) => {
          const source = await client.query(
            `SELECT id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                    state, lease_owner, lease_expires_at, attempt, requested_by
             FROM operations
             WHERE id = $1 AND state = 'expired' AND action <> 'reboot'
             FOR UPDATE`,
            [resume.sourceOperationId],
          )
          const sourceOperation = source.rows[0]
          if (!sourceOperation) return null

          const existing = await client.query(
            `SELECT id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                    state, lease_owner, lease_expires_at, attempt, requested_by, resumed_from_operation_id
             FROM operations
             WHERE idempotency_key = $1
             FOR UPDATE`,
            [resume.idempotencyKey],
          )
          if (existing.rows[0]) return { ...mapOperation(existing.rows[0]), wasCreated: false }

          const inserted = await client.query(
            `INSERT INTO operations (
              id, device_id, adapter_kind, action, artifact_id, idempotency_key,
              state, requested_by, requested_at, resumed_from_operation_id
            ) VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, now(), $8)
            RETURNING id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                      state, lease_owner, lease_expires_at, attempt, requested_by, resumed_from_operation_id`,
            [
              resume.id, sourceOperation.device_id, sourceOperation.adapter_kind, sourceOperation.action,
              sourceOperation.artifact_id, resume.idempotencyKey, resume.requestedBy, resume.sourceOperationId,
            ],
          )

          const sourceSequence = await nextEventSequence(client, resume.sourceOperationId)
          await appendEvent(client, {
            id: createId(), operationId: resume.sourceOperationId, sequence: sourceSequence,
            eventType: 'operation.resume.authorized', severity: 'warning', message: 'Reprise explicitement autorisée',
            payloadRedacted: { resumedOperationId: resume.id, decision: resume.decision, evidence: resume.evidence },
          })
          await appendEvent(client, {
            id: createId(), operationId: resume.id, sequence: 1,
            eventType: 'operation.queued', severity: 'info', message: 'Opération reprise créée',
            payloadRedacted: {
              adapterKind: sourceOperation.adapter_kind, action: sourceOperation.action,
              resumedFromOperationId: resume.sourceOperationId,
            },
          })
          return { ...mapOperation(inserted.rows[0]), wasCreated: true }
        })
      } catch (error) {
        if (isActiveOperationConflict(error)) {
          throw new Error('Une opération active existe déjà pour cet appareil.')
        }
        throw error
      }
    },

    async claim({ deviceId, leaseOwner, leaseDurationMilliseconds }) {
      requireBoundedString(deviceId, 'deviceId', 36)
      requireBoundedString(leaseOwner, 'leaseOwner', 160)
      if (!Number.isInteger(leaseDurationMilliseconds) || leaseDurationMilliseconds < 1 || leaseDurationMilliseconds > 3_600_000) {
        throw new Error('leaseDurationMilliseconds doit être un entier compris entre 1 et 3600000.')
      }

      return withTransaction(async (client) => {
        const claimed = await client.query(
          `WITH candidate AS (
             SELECT id
             FROM operations
             WHERE device_id = $1 AND state = 'queued' AND action <> 'reboot'
             ORDER BY requested_at ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1
           )
           UPDATE operations AS operation
           SET state = 'claimed',
               lease_owner = $2,
               lease_expires_at = now() + ($3 * interval '1 millisecond'),
               attempt = operation.attempt + 1,
               started_at = COALESCE(operation.started_at, now())
           FROM candidate
           WHERE operation.id = candidate.id
           RETURNING operation.id, operation.device_id, operation.adapter_kind, operation.action,
                     operation.artifact_id, operation.idempotency_key, operation.state,
                     operation.lease_owner, operation.lease_expires_at, operation.attempt,
                     operation.requested_by`,
          [deviceId, leaseOwner, leaseDurationMilliseconds],
        )
        if (!claimed.rows[0]) return null

        const sequence = await nextEventSequence(client, claimed.rows[0].id)
        await appendEvent(client, {
          id: createId(), operationId: claimed.rows[0].id, sequence,
          eventType: 'operation.claimed', severity: 'info', message: 'Opération réclamée',
          payloadRedacted: { leaseOwner },
        })
        return mapOperation(claimed.rows[0])
      })
    },

    async renewLease({ operationId, deviceId, leaseOwner, leaseDurationMilliseconds }) {
      requireBoundedString(operationId, 'operationId', 36)
      requireBoundedString(deviceId, 'deviceId', 36)
      requireBoundedString(leaseOwner, 'leaseOwner', 160)
      if (!Number.isInteger(leaseDurationMilliseconds) || leaseDurationMilliseconds < 1 || leaseDurationMilliseconds > 3_600_000) {
        throw new Error('leaseDurationMilliseconds doit être un entier compris entre 1 et 3600000.')
      }

      return withTransaction(async (client) => {
        const renewed = await client.query(
          `UPDATE operations
           SET lease_expires_at = now() + ($4 * interval '1 millisecond')
           WHERE id = $1
             AND device_id = $2
             AND lease_owner = $3
             AND lease_expires_at > now()
             AND state NOT IN ('done', 'failed', 'cancelled', 'expired')
           RETURNING id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                     state, lease_owner, lease_expires_at, attempt, requested_by`,
          [operationId, deviceId, leaseOwner, leaseDurationMilliseconds],
        )
        if (!renewed.rows[0]) return null

        const sequence = await nextEventSequence(client, operationId)
        await appendEvent(client, {
          id: createId(), operationId, sequence,
          eventType: 'operation.lease.renewed', severity: 'info', message: 'Lease renouvelée',
          payloadRedacted: {},
        })
        return mapOperation(renewed.rows[0])
      })
    },

    async authorizeArtifactDownload({ operationId, deviceId, leaseOwner }) {
      requireBoundedString(operationId, 'operationId', 36)
      requireBoundedString(deviceId, 'deviceId', 36)
      requireBoundedString(leaseOwner, 'leaseOwner', 160)

      return withTransaction(async (client) => {
        const authorized = await client.query(
          `SELECT operation.id AS operation_id,
                  artifact.id, artifact.kind, artifact.version, artifact.sha256, artifact.byte_size,
                  artifact.validation_state, artifact.storage_key
           FROM operations AS operation
           JOIN artifacts AS artifact ON artifact.id = operation.artifact_id
           WHERE operation.id = $1
             AND operation.device_id = $2
             AND operation.lease_owner = $3
             AND operation.lease_expires_at > now()
             AND operation.state NOT IN ('done', 'failed', 'cancelled', 'expired')
             AND artifact.validation_state = 'validated'
           FOR UPDATE OF operation`,
          [operationId, deviceId, leaseOwner],
        )
        const row = authorized.rows[0]
        if (!row) return null

        const sequence = await nextEventSequence(client, operationId)
        const artifact = mapDownloadableArtifact(row)
        await appendEvent(client, {
          id: createId(), operationId, sequence,
          eventType: 'operation.artifact.download.authorized', severity: 'info', message: 'Téléchargement d’artefact autorisé',
          payloadRedacted: { artifactId: artifact.id, sha256: artifact.sha256 },
        })
        return { operationId: row.operation_id, artifact }
      })
    },

    async recordAgentEvent({ operationId, deviceId, leaseOwner, phase, percent, code, message, observedVersion }) {
      requireBoundedString(operationId, 'operationId', 36)
      requireBoundedString(deviceId, 'deviceId', 36)
      requireBoundedString(leaseOwner, 'leaseOwner', 160)
      requireBoundedString(phase, 'phase', 64)
      requireBoundedString(code, 'code', 96)
      requireBoundedString(message, 'message', 512)
      requireBoundedString(observedVersion, 'observedVersion', 160)
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(phase)) throw new Error('phase invalide.')
      if (!/^[a-z][a-z0-9.-]{0,95}$/.test(code)) throw new Error('code invalide.')
      if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error('percent doit être un entier entre 0 et 100.')

      return withTransaction(async (client) => {
        const current = await client.query(
          `SELECT id
           FROM operations
           WHERE id = $1
             AND device_id = $2
             AND lease_owner = $3
             AND lease_expires_at > now()
             AND state NOT IN ('done', 'failed', 'cancelled', 'expired')
           FOR UPDATE`,
          [operationId, deviceId, leaseOwner],
        )
        if (!current.rows[0]) return null

        const sequence = await nextEventSequence(client, operationId)
        await appendEvent(client, {
          id: createId(), operationId, sequence,
          eventType: 'operation.agent.reported', severity: 'info', message,
          payloadRedacted: { phase, percent, code, observedVersion },
        })
        return { operationId, sequence }
      })
    },

    async expireLeases() {
      return withTransaction(async (client) => {
        const expired = await client.query(
          `WITH candidates AS (
             SELECT id
             FROM operations
             WHERE lease_expires_at <= now()
               AND state NOT IN ('done', 'failed', 'cancelled', 'expired')
             FOR UPDATE SKIP LOCKED
           )
           UPDATE operations AS operation
           SET state = 'expired',
               lease_owner = NULL,
               lease_expires_at = NULL,
               finished_at = COALESCE(operation.finished_at, now())
           FROM candidates
           WHERE operation.id = candidates.id
           RETURNING operation.id, operation.device_id, operation.adapter_kind, operation.action,
                     operation.artifact_id, operation.idempotency_key, operation.state,
                     operation.lease_owner, operation.lease_expires_at, operation.attempt,
                     operation.requested_by`,
        )
        for (const row of expired.rows) {
          const sequence = await nextEventSequence(client, row.id)
          await appendEvent(client, {
            id: createId(), operationId: row.id, sequence,
            eventType: 'operation.lease.expired', severity: 'warning', message: 'Lease expirée',
            payloadRedacted: {},
          })
        }
        return expired.rows.map(mapOperation)
      })
    },

    /**
     * Compte les opérations actives (non terminales) d'un appareil.
     * `pending` = encore en file (queued) ; `inProgress` = réclamée et au-delà
     * mais pas encore terminale. Sert au dialogue de confirmation admin.
     */
    async countActiveForDevice({ deviceId }) {
      requireBoundedString(deviceId, 'deviceId', 36)
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT
             COUNT(*) FILTER (WHERE state = 'queued') AS pending,
             COUNT(*) FILTER (
               WHERE state NOT IN ('queued', 'done', 'failed', 'cancelled', 'expired')
             ) AS in_progress
           FROM operations
           WHERE device_id = $1`,
          [deviceId],
        )
        const row = result.rows[0] ?? {}
        const pending = Number(row.pending ?? 0)
        const inProgress = Number(row.in_progress ?? 0)
        return { pending, inProgress, total: pending + inProgress }
      })
    },

    /**
     * Arrête TOUTES les opérations actives d'un appareil dans une seule
     * transaction : pending et en-cours passent en `cancelled` (état final
     * explicite), leases libérées (`lease_owner`/`lease_expires_at` à NULL),
     * `finished_at` posé, motif stable conservé dans `failure_code` et un
     * événement `operation.cancelled` horodaté par opération.
     * Optionnellement (`deleteOperations`) supprime ensuite tout l'historique
     * d'opérations de l'appareil pour permettre la suppression définitive.
     * Idempotent : une seconde exécution ne trouve plus d'opération active.
     */
    async stopAllForDevice({ deviceId, reason, deleteOperations = false }) {
      requireBoundedString(deviceId, 'deviceId', 36)
      requireBoundedString(reason, 'reason', 160)
      return withTransaction(async (client) => {
        const stopped = await cancelActiveOperations(client, { deviceId, reason, createId })
        let deleted = 0
        if (deleteOperations) {
          const removed = await client.query('DELETE FROM operations WHERE device_id = $1', [deviceId])
          deleted = removed.rowCount ?? 0
        }
        return { ...stopped, deleted }
      })
    },

    /**
     * Archive un appareil ET annule toutes ses opérations actives dans UNE
     * seule transaction. La ligne `devices` est verrouillée en premier
     * (`SELECT ... FOR UPDATE`) : deux archivages concurrents se sérialisent,
     * et aucun arrêt n'est conditionné à un comptage préalable — une opération
     * créée pendant la confirmation est annulée avant la pose de
     * `archived_at`. Retourne `found: false` si l'appareil n'existe pas ;
     * `archivedDevice: null` s'il était déjà archivé (annulation idempotente).
     */
    async archiveDeviceWithOperationCancellation({ deviceId, reason }) {
      requireBoundedString(deviceId, 'deviceId', 36)
      requireBoundedString(reason, 'reason', 160)
      return withTransaction(async (client) => {
        const device = await client.query(
          'SELECT id FROM devices WHERE id = $1 FOR UPDATE',
          [deviceId],
        )
        if (device.rowCount !== 1) {
          return {
            found: false, archivedDevice: null,
            cancelled: [], pendingCancelled: 0, inProgressAborted: 0,
          }
        }
        const stopped = await cancelActiveOperations(client, { deviceId, reason, createId })
        const archived = await client.query(
          `UPDATE devices
           SET archived_at = now(), updated_at = now()
           WHERE id = $1 AND archived_at IS NULL
           RETURNING id, device_public_id, display_name, enrollment_state, group_id, reported_versions, archived_at`,
          [deviceId],
        )
        return { found: true, archivedDevice: mapDeviceRow(archived.rows[0]), ...stopped }
      })
    },

    async transition({ operationId, leaseOwner, state, message, payloadRedacted }) {
      requireBoundedString(operationId, 'operationId', 36)
      requireBoundedString(leaseOwner, 'leaseOwner', 160)
      requireBoundedString(message, 'message', 1_000)
      requireObject(payloadRedacted, 'payloadRedacted')
      if (!STATES.has(state) || state === 'queued' || state === 'claimed') {
        throw new Error('Transition d’opération non autorisée.')
      }

      return withTransaction(async (client) => {
        const current = await client.query(
          `SELECT id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                  state, lease_owner, lease_expires_at, attempt, requested_by
           FROM operations
           WHERE id = $1 AND lease_owner = $2 AND lease_expires_at > now()
           FOR UPDATE`,
          [operationId, leaseOwner],
        )
        const currentOperation = current.rows[0]
        if (!currentOperation) throw new Error('Lease d’opération absente ou expirée.')
        if (!TRANSITIONS.get(currentOperation.state)?.has(state)) {
          throw new Error('Transition d’opération non autorisée.')
        }

        const terminal = TERMINAL_STATES.has(state)
        const updated = await client.query(
          `UPDATE operations
           SET state = $2,
               finished_at = CASE WHEN $3 THEN now() ELSE NULL END,
               lease_owner = CASE WHEN $3 THEN NULL ELSE lease_owner END,
               lease_expires_at = CASE WHEN $3 THEN NULL ELSE lease_expires_at END
           WHERE id = $1
           RETURNING id, device_id, adapter_kind, action, artifact_id, idempotency_key,
                     state, lease_owner, lease_expires_at, attempt, requested_by`,
          [operationId, state, terminal],
        )
        const sequence = await nextEventSequence(client, operationId)
        await appendEvent(client, {
          id: createId(), operationId, sequence,
          eventType: 'operation.state.changed', severity: state === 'failed' ? 'error' : 'info',
          message, payloadRedacted,
        })
        return mapOperation(updated.rows[0])
      })
    },
  })
}
