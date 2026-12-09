import { Client } from 'pg'

function requireBoundedString(value, field, maximum = 160) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} doit contenir entre 1 et ${maximum} caractères.`)
  }
}

function normalizeEntry(input) {
  requireBoundedString(input.id, 'id', 36)
  requireBoundedString(input.actorType, 'actorType', 64)
  requireBoundedString(input.actorId, 'actorId', 160)
  requireBoundedString(input.action, 'action', 160)
  requireBoundedString(input.objectType, 'objectType', 96)
  requireBoundedString(input.objectId, 'objectId', 160)
  requireBoundedString(input.result, 'result', 64)

  if (input.correlationId !== null && input.correlationId !== undefined && typeof input.correlationId !== 'string') {
    throw new Error('correlationId doit être une chaîne ou null.')
  }
  if (typeof input.metadataRedacted !== 'object' || input.metadataRedacted === null || Array.isArray(input.metadataRedacted)) {
    throw new Error('metadataRedacted doit être un objet.')
  }

  return {
    id: input.id,
    actorType: input.actorType,
    actorId: input.actorId,
    action: input.action,
    objectType: input.objectType,
    objectId: input.objectId,
    correlationId: input.correlationId ?? null,
    result: input.result,
    metadataRedacted: input.metadataRedacted,
  }
}

function mapEntry(row) {
  return {
    id: row.id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    action: row.action,
    objectType: row.object_type,
    objectId: row.object_id,
    correlationId: row.correlation_id,
    result: row.result,
    metadataRedacted: row.metadata_redacted,
  }
}

export function createAuditLogRepository({
  databaseUrl,
  createClient = (options) => new Client(options),
}) {
  return Object.freeze({
    async append(input) {
      const entry = normalizeEntry(input)
      const client = createClient({ connectionString: databaseUrl })
      try {
        await client.connect()
        const result = await client.query(
          `INSERT INTO audit_log (
            id, actor_type, actor_id, action, object_type, object_id,
            correlation_id, result, metadata_redacted, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
          RETURNING id, actor_type, actor_id, action, object_type, object_id,
                    correlation_id, result, metadata_redacted`,
          [
            entry.id,
            entry.actorType,
            entry.actorId,
            entry.action,
            entry.objectType,
            entry.objectId,
            entry.correlationId,
            entry.result,
            entry.metadataRedacted,
          ],
        )
        return mapEntry(result.rows[0])
      } finally {
        await client.end()
      }
    },
  })
}
