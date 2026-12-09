import { Client } from 'pg'

function requireBoundedString(value, field, maximum) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} doit contenir entre 1 et ${maximum} caractères.`)
  }
}

function normalizeDevice(input) {
  requireBoundedString(input.id, 'id', 36)
  requireBoundedString(input.devicePublicId, 'devicePublicId', 128)
  requireBoundedString(input.displayName, 'displayName', 160)
  requireBoundedString(input.enrollmentState, 'enrollmentState', 64)

  if (input.groupId !== null && input.groupId !== undefined && typeof input.groupId !== 'string') {
    throw new Error('groupId doit être une chaîne ou null.')
  }
  if (typeof input.reportedVersions !== 'object' || input.reportedVersions === null || Array.isArray(input.reportedVersions)) {
    throw new Error('reportedVersions doit être un objet.')
  }

  return {
    id: input.id,
    devicePublicId: input.devicePublicId,
    displayName: input.displayName,
    enrollmentState: input.enrollmentState,
    groupId: input.groupId ?? null,
    reportedVersions: input.reportedVersions,
  }
}

export function mapDeviceRow(row) {
  if (!row) {
    return null
  }

  const device = {
    id: row.id,
    devicePublicId: row.device_public_id,
    displayName: row.display_name,
    enrollmentState: row.enrollment_state,
    groupId: row.group_id,
    reportedVersions: row.reported_versions,
  }
  if (Object.hasOwn(row, 'last_seen_at')) device.lastSeenAt = row.last_seen_at
  if (Object.hasOwn(row, 'archived_at')) device.archivedAt = row.archived_at
  return device
}

export function createDeviceRepository({
  databaseUrl,
  createClient = (options) => new Client(options),
}) {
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
    async create(input) {
      const device = normalizeDevice(input)
      const idempotencyKey = input.idempotencyKey
      if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._-]{1,160}$/.test(idempotencyKey))) {
        throw new Error('idempotencyKey est invalide.')
      }
      return withClient(async (client) => {
        if (idempotencyKey === undefined) {
          const result = await client.query(
            `INSERT INTO devices (
              id,
              device_public_id,
              display_name,
              enrollment_state,
              group_id,
              reported_versions,
              created_at,
              updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, now(), now())
            RETURNING id, device_public_id, display_name, enrollment_state, group_id, reported_versions`,
            [device.id, device.devicePublicId, device.displayName, device.enrollmentState, device.groupId, device.reportedVersions],
          )
          return mapDeviceRow(result.rows[0])
        }
        const inserted = await client.query(
          `INSERT INTO devices (
            id, device_public_id, display_name, enrollment_state, group_id, reported_versions, idempotency_key, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
          ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
          RETURNING id, device_public_id, display_name, enrollment_state, group_id, reported_versions`,
          [device.id, device.devicePublicId, device.displayName, device.enrollmentState, device.groupId, device.reportedVersions, idempotencyKey],
        )
        if (inserted.rows[0]) return { ...mapDeviceRow(inserted.rows[0]), wasCreated: true }
        const existing = await client.query(
          `SELECT id, device_public_id, display_name, enrollment_state, group_id, reported_versions
           FROM devices WHERE idempotency_key = $1`,
          [idempotencyKey],
        )
        if (!existing.rows[0]) throw new Error('Création idempotente incohérente.')
        return { ...mapDeviceRow(existing.rows[0]), wasCreated: false }
      })
    },

    async list({ limit, offset, includeArchived = false }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
        throw new Error('Pagination invalide.')
      }
      if (typeof includeArchived !== 'boolean') {
        throw new Error('includeArchived doit être un booléen.')
      }
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT id, device_public_id, display_name, enrollment_state, last_seen_at, reported_versions, group_id,
                  archived_at, COUNT(*) OVER() AS total_count
           FROM devices
           WHERE $3::boolean OR archived_at IS NULL
           ORDER BY created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [limit, offset, includeArchived],
        )
        const total = result.rows[0] ? Number(result.rows[0].total_count) : 0
        return { items: result.rows.map(mapDeviceRow), page: { limit, offset, total } }
      })
    },

    async findById(id) {
      requireBoundedString(id, 'id', 36)
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT id, device_public_id, display_name, enrollment_state, last_seen_at, reported_versions, group_id
           FROM devices
           WHERE id = $1`,
          [id],
        )
        return mapDeviceRow(result.rows[0])
      })
    },

    async findByPublicId(devicePublicId) {
      requireBoundedString(devicePublicId, 'devicePublicId', 128)
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT id, device_public_id, display_name, enrollment_state, group_id, reported_versions
           FROM devices
           WHERE device_public_id = $1`,
          [devicePublicId],
        )
        return mapDeviceRow(result.rows[0])
      })
    },

    /**
     * Archive un appareil : il sort de la liste, l'historique reste en base.
     * Retourne la ligne mise à jour, ou null si l'appareil n'existe pas ou
     * s'il était déjà archivé.
     */
    async archive(id) {
      requireBoundedString(id, 'id', 36)
      return withClient(async (client) => {
        const result = await client.query(
          `UPDATE devices
           SET archived_at = now(), updated_at = now()
           WHERE id = $1 AND archived_at IS NULL
           RETURNING id, device_public_id, display_name, enrollment_state, group_id, reported_versions, archived_at`,
          [id],
        )
        return mapDeviceRow(result.rows[0])
      })
    },

    /** Annule l'archivage. Les certificats révoqués le restent : réenrôlement requis. */
    async restore(id) {
      requireBoundedString(id, 'id', 36)
      return withClient(async (client) => {
        const result = await client.query(
          `UPDATE devices
           SET archived_at = NULL, updated_at = now()
           WHERE id = $1 AND archived_at IS NOT NULL
           RETURNING id, device_public_id, display_name, enrollment_state, group_id, reported_versions, archived_at`,
          [id],
        )
        return mapDeviceRow(result.rows[0])
      })
    },

    /**
     * Lit, sans verrou, l'existence de l'appareil et le nombre de références
     * qui bloqueraient une suppression définitive au niveau de la base
     * (opérations et cibles de campagne). Sert à décider, avant toute
     * mutation, entre suppression directe, confirmation ou refus.
     */
    async countReferences(id) {
      requireBoundedString(id, 'id', 36)
      return withClient(async (client) => {
        const device = await client.query('SELECT id FROM devices WHERE id = $1', [id])
        if (device.rowCount !== 1) return { found: false, operations: 0, campaignTargets: 0 }
        const references = await client.query(
          `SELECT
             (SELECT COUNT(*) FROM operations WHERE device_id = $1) AS operations,
             (SELECT COUNT(*) FROM campaign_targets WHERE device_id = $1) AS campaign_targets`,
          [id],
        )
        return {
          found: true,
          operations: Number(references.rows[0].operations),
          campaignTargets: Number(references.rows[0].campaign_targets),
        }
      })
    },

    /**
     * Suppression définitive, refusée dès qu'une opération ou une cible de
     * campagne référence l'appareil (ces tables ne sont pas en cascade : les
     * effacer détruirait l'historique des interventions).
     */
    async remove(id) {
      requireBoundedString(id, 'id', 36)
      return withClient(async (client) => {
        await client.query('BEGIN')
        try {
          const device = await client.query(
            'SELECT id FROM devices WHERE id = $1 FOR UPDATE',
            [id],
          )
          if (device.rowCount !== 1) {
            await client.query('ROLLBACK')
            return { removed: false, reason: 'not_found', blocking: { operations: 0, campaignTargets: 0 } }
          }
          const references = await client.query(
            `SELECT
               (SELECT COUNT(*) FROM operations WHERE device_id = $1) AS operations,
               (SELECT COUNT(*) FROM campaign_targets WHERE device_id = $1) AS campaign_targets`,
            [id],
          )
          const operations = Number(references.rows[0].operations)
          const campaignTargets = Number(references.rows[0].campaign_targets)
          if (operations > 0 || campaignTargets > 0) {
            await client.query('ROLLBACK')
            return {
              removed: false,
              reason: 'history_present',
              blocking: { operations, campaignTargets },
            }
          }
          // device_credentials, device_enrollment_invitations et
          // device_certificates suivent par ON DELETE CASCADE.
          await client.query('DELETE FROM devices WHERE id = $1', [id])
          await client.query('COMMIT')
          return { removed: true, reason: null, blocking: { operations: 0, campaignTargets: 0 } }
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {})
          throw error
        }
      })
    },
  })
}
