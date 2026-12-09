import { createHash } from 'node:crypto'
import { Client } from 'pg'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/
const GLOBAL_REBOOT_CONCURRENCY_LIMIT = 4

function invalid() { const error = new Error('Persistance reboot indisponible.'); error.code = 'MLC_REBOOT_UNAVAILABLE'; return error }
function requiredUuid(value) { if (typeof value !== 'string' || !UUID.test(value)) throw invalid(); return value }
function requiredText(value, maximum = 160) { if (typeof value !== 'string' || value.length < 1 || value.length > maximum) throw invalid(); return value }
function requiredIso(value) { if (typeof value !== 'string' || !ISO_UTC.test(value) || Number.isNaN(Date.parse(value))) throw invalid(); return value }
function nonceReference(value) { return createHash('sha256').update(value).digest('hex') }
function requiredDate(value) { if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw invalid(); return value }

export function createRebootIntentRepository({ databaseUrl, createClient = (options) => new Client(options) } = {}) {
  if (typeof databaseUrl !== 'string' || databaseUrl.length === 0 || typeof createClient !== 'function') throw invalid()
  async function transaction(work) {
    const client = createClient({ connectionString: databaseUrl })
    try { await client.connect(); await client.query('BEGIN'); const result = await work(client); await client.query('COMMIT'); return result }
    catch (error) { try { await client.query('ROLLBACK') } catch {} throw error } finally { await client.end() }
  }
  return Object.freeze({
    async resolveTargets(deviceIds) {
      if (!Array.isArray(deviceIds) || deviceIds.length === 0 || deviceIds.some((id) => !UUID.test(id))) throw invalid()
      return transaction(async (client) => {
        const result = await client.query(`SELECT device.id, device.device_public_id, device.display_name, device.enrollment_state, device.archived_at,
          latest.report #>> '{variables,bootId}' AS pre_boot_id
          FROM devices device
          LEFT JOIN LATERAL (
            SELECT report FROM device_reports
            WHERE device_id = device.id
            ORDER BY collected_at DESC
            LIMIT 1
          ) latest ON true
          WHERE device.id = ANY($1::uuid[]) FOR SHARE OF device`, [deviceIds])
        const byId = new Map(result.rows.map((row) => [row.id, row]))
        return deviceIds.map((deviceId) => {
          const row = byId.get(deviceId)
          // migrations/005 n'autorise que pending/enrolled/revoked ; l'archivage
          // est une colonne (migrations/008), pas un état d'enrôlement.
          if (!row || row.enrollment_state !== 'enrolled' || row.archived_at !== null) return { deviceId, status: 'rejected', code: 'unknown-or-inactive-device' }
          if (typeof row.pre_boot_id !== 'string' || row.pre_boot_id.length < 1 || row.pre_boot_id.length > 512) return { deviceId, status: 'rejected', code: 'boot-baseline-unavailable' }
          return { deviceId, devicePublicId: row.device_public_id, displayName: row.display_name, status: 'ready', bootId: row.pre_boot_id }
        })
      })
    },
    async saveDraft(draft, { actor, idempotencyKey }) {
      requiredUuid(draft?.intentId); requiredText(actor); requiredText(idempotencyKey); if (!DIGEST.test(draft?.targetDigest) || !Array.isArray(draft.targets) || draft.targets.length === 0) throw invalid()
      return transaction(async (client) => {
        await client.query(`INSERT INTO reboot_intents (intent_id, requested_by, state, target_digest, request_idempotency_key)
          VALUES ($1, $2, 'draft', $3, $4) ON CONFLICT (requested_by, request_idempotency_key) DO NOTHING`, [draft.intentId, actor, draft.targetDigest, idempotencyKey])
        for (const target of draft.targets) {
          requiredUuid(target.deviceId)
          await client.query(`INSERT INTO reboot_intent_targets (intent_id, device_id, device_public_id_at_confirmation, display_name_at_confirmation, pre_boot_id, state)
            VALUES ($1, $2, $3, $4, $5, 'draft') ON CONFLICT (intent_id, device_id) DO NOTHING`, [draft.intentId, target.deviceId, target.devicePublicId, target.displayName, target.bootId])
        }
        return draft
      })
    },
    async loadDraft(intentId) {
      requiredUuid(intentId)
      return transaction(async (client) => {
        const intent = await client.query(`SELECT intent_id, requested_by, state, target_digest FROM reboot_intents WHERE intent_id = $1 FOR SHARE`, [intentId])
        const row = intent.rows[0]; if (!row || row.state !== 'draft') return null
        const targets = await client.query(`SELECT device_id, device_public_id_at_confirmation, display_name_at_confirmation, pre_boot_id
          FROM reboot_intent_targets WHERE intent_id = $1 ORDER BY device_id FOR SHARE`, [intentId])
        return { intentId: row.intent_id, requestedBy: row.requested_by, state: row.state, targetDigest: row.target_digest, targets: targets.rows.map((target) => ({ deviceId: target.device_id, devicePublicId: target.device_public_id_at_confirmation, displayName: target.display_name_at_confirmation, bootId: target.pre_boot_id })) }
      })
    },
    async confirm({ intentId, actor, idempotencyKey, confirmedAt, expiresAt, targetDigest, targets }) {
      requiredUuid(intentId); requiredText(actor); requiredText(idempotencyKey); requiredIso(confirmedAt); requiredIso(expiresAt)
      if (!DIGEST.test(targetDigest) || !Array.isArray(targets) || targets.length === 0 || new Date(expiresAt).getTime() !== new Date(confirmedAt).getTime() + 300000) throw invalid()
      return transaction(async (client) => {
        const current = await client.query(`SELECT intent_id, requested_by, state, target_digest, confirmed_at, expires_at
          FROM reboot_intents WHERE intent_id = $1 FOR UPDATE`, [intentId])
        const intent = current.rows[0]
        if (!intent || intent.requested_by !== actor || intent.target_digest !== targetDigest || !['draft', 'accepted'].includes(intent.state)) return null
        if (intent.state === 'accepted') return { intentId, state: 'accepted' }
        await client.query(`UPDATE reboot_intents SET state = 'accepted', confirmed_at = $2, expires_at = $3, confirm_idempotency_key = $4
          WHERE intent_id = $1 AND state = 'draft'`, [intentId, confirmedAt, expiresAt, idempotencyKey])
        for (const target of targets) {
          requiredUuid(target.deviceId); requiredUuid(target.operationId); requiredUuid(target.executionNonce)
          await client.query(`INSERT INTO operations (id, device_id, adapter_kind, action, artifact_id, idempotency_key, state, requested_by, requested_at)
            VALUES ($1, $2, 'companion-runtime', 'reboot', NULL, $3, 'queued', $4, $5)`, [target.operationId, target.deviceId, `reboot:${intentId}:${target.deviceId}`, actor, confirmedAt])
          await client.query(`UPDATE reboot_intent_targets SET operation_id = $3, execution_nonce_reference = $4, execution_nonce = $5, state = 'queued'
            WHERE intent_id = $1 AND device_id = $2 AND state = 'draft'`, [intentId, target.deviceId, target.operationId, nonceReference(target.executionNonce), target.executionNonce])
        }
        const stored = await client.query(`SELECT intent_id, state FROM reboot_intents WHERE intent_id = $1`, [intentId])
        return stored.rows[0] ? { intentId: stored.rows[0].intent_id, state: stored.rows[0].state } : null
      })
    },
    async loadIntent(intentId) {
      requiredUuid(intentId)
      return transaction(async (client) => {
        const intent = await client.query(`SELECT intent_id, requested_by, state FROM reboot_intents WHERE intent_id = $1 FOR SHARE`, [intentId])
        const row = intent.rows[0]; if (!row) return null
        const targets = await client.query(`SELECT device_id, operation_id, state, failure_code
          FROM reboot_intent_targets WHERE intent_id = $1 ORDER BY device_id FOR SHARE`, [intentId])
        return { intentId: row.intent_id, requestedBy: row.requested_by, state: row.state, results: targets.rows.map((target) => ({ deviceId: target.device_id, operationId: target.operation_id, state: target.state, failureCode: target.failure_code ?? undefined })) }
      })
    },
    async claim({ deviceId, now }) {
      requiredUuid(deviceId); const instant = requiredDate(now).toISOString()
      return transaction(async (client) => {
        // The singleton row serializes all claims. A per-device partial index
        // alone cannot impose a fleet-wide bound when several agents poll.
        await client.query(`SELECT singleton FROM reboot_dispatch_gate WHERE singleton = true FOR UPDATE`)
        // Purge à la volée des cibles dont l'intention a dépassé son TTL, y
        // compris celles déjà claimées/dispatchées : sans cela une cible morte
        // reste comptée dans le plafond global et le sature durablement.
        // Le nettoyage précède le comptage pour libérer la place laissée par
        // une intention expirée (bug terrain 94296e1b).
        await client.query(`UPDATE reboot_intent_targets target SET state = 'expired', failure_code = 'business-ttl-expired'
          FROM reboot_intents intent
          WHERE target.intent_id = intent.intent_id
            AND target.state IN ('queued', 'claimed', 'dispatched', 'unconfirmed', 'execution-unknown')
            AND intent.expires_at <= $1`, [instant])
        const active = await client.query(`SELECT COUNT(*)::int AS active_count FROM reboot_intent_targets
          WHERE state IN ('claimed', 'dispatched', 'unconfirmed', 'execution-unknown')`)
        if (Number(active.rows[0]?.active_count) >= GLOBAL_REBOOT_CONCURRENCY_LIMIT) return null
        const candidate = await client.query(`SELECT target.intent_id, target.device_id, target.operation_id, target.execution_nonce, intent.target_digest, intent.expires_at
          FROM reboot_intent_targets target JOIN reboot_intents intent ON intent.intent_id = target.intent_id
          WHERE target.device_id = $1 AND target.state = 'queued' AND intent.state = 'accepted' AND intent.expires_at > $2
          ORDER BY intent.confirmed_at ASC FOR UPDATE OF target, intent SKIP LOCKED LIMIT 1`, [deviceId, instant])
        const target = candidate.rows[0]
        if (!target) return null
        await client.query(`UPDATE reboot_intent_targets SET state = 'claimed' WHERE intent_id = $1 AND device_id = $2 AND state = 'queued'`, [target.intent_id, deviceId])
        return { operationId: target.operation_id, intentId: target.intent_id, deviceId: target.device_id, executionNonce: target.execution_nonce, targetDigest: target.target_digest, expiresAt: target.expires_at }
      })
    },
    async markDispatched({ deviceId, operationId, dispatchedAt }) {
      requiredUuid(deviceId); requiredUuid(operationId); requiredIso(dispatchedAt)
      return transaction(async (client) => {
        const updated = await client.query(`UPDATE reboot_intent_targets target SET state = 'dispatched', dispatched_at = $3, execution_nonce = NULL
          FROM reboot_intents intent
          WHERE target.intent_id = intent.intent_id AND target.device_id = $1 AND target.operation_id = $2
            AND target.state = 'claimed' AND intent.state = 'accepted' AND intent.expires_at > $3
          RETURNING target.intent_id, target.device_id, target.operation_id, target.state`, [deviceId, operationId, dispatchedAt])
        const target = updated.rows[0]
        return target ? { intentId: target.intent_id, deviceId: target.device_id, operationId: target.operation_id, state: target.state } : null
      })
    },
    async markExecutionUnknown({ deviceId, operationId, reportedAt }) {
      requiredUuid(deviceId); requiredUuid(operationId); requiredIso(reportedAt)
      return transaction(async (client) => {
        const updated = await client.query(`UPDATE reboot_intent_targets target SET state = 'execution-unknown', failure_code = 'report-lost-after-privileged-boundary'
          FROM reboot_intents intent
          WHERE target.intent_id = intent.intent_id AND target.device_id = $1 AND target.operation_id = $2
            AND target.state IN ('claimed', 'dispatched', 'execution-unknown') AND intent.state = 'accepted' AND intent.expires_at > $3
          RETURNING target.intent_id, target.device_id, target.operation_id, target.state`, [deviceId, operationId, reportedAt])
        const target = updated.rows[0]
        return target ? { intentId: target.intent_id, deviceId: target.device_id, operationId: target.operation_id, state: target.state } : null
      })
    },
    async recordBootEvidence({ deviceId, operationId, bootId, bootedAt }) {
      requiredUuid(deviceId); requiredUuid(operationId); requiredText(bootId, 512); requiredIso(bootedAt)
      return transaction(async (client) => {
        const targetResult = await client.query(`SELECT target.intent_id, target.device_id, target.pre_boot_id, target.state FROM reboot_intent_targets target
          JOIN reboot_intents intent ON intent.intent_id = target.intent_id
          WHERE target.device_id = $1 AND target.operation_id = $2
            AND target.state IN ('dispatched', 'unconfirmed')
            AND intent.expires_at > now()
            AND intent.confirmed_at <= $3
            AND $3 < intent.expires_at FOR UPDATE OF target, intent`, [deviceId, operationId, bootedAt])
        const target = targetResult.rows[0]
        if (!target || typeof target.pre_boot_id !== 'string' || target.pre_boot_id.length === 0 || target.pre_boot_id === bootId) return null
        await client.query(`UPDATE reboot_intent_targets SET state = 'confirmed', observed_boot_id = $3, confirmed_at = now(), failure_code = NULL
          WHERE intent_id = $1 AND device_id = $2 AND pre_boot_id IS DISTINCT FROM $3`, [target.intent_id, deviceId, bootId])
        const intent = await client.query(`SELECT intent_id, state FROM reboot_intents WHERE intent_id = $1`, [target.intent_id])
        return intent.rows[0] ? { intentId: intent.rows[0].intent_id, state: 'confirmed' } : null
      })
    },
    async recordBootEvidenceFromTelemetry({ deviceId, bootId, bootedAt }) {
      requiredUuid(deviceId); requiredText(bootId, 512); requiredIso(bootedAt)
      return transaction(async (client) => {
        const targetResult = await client.query(`SELECT target.intent_id, target.device_id, target.operation_id, target.pre_boot_id FROM reboot_intent_targets target
          JOIN reboot_intents intent ON intent.intent_id = target.intent_id
          WHERE target.device_id = $1 AND target.state = 'dispatched' AND intent.state = 'accepted'
            AND target.dispatched_at IS NOT NULL AND target.dispatched_at < $3
            AND intent.expires_at > now() AND intent.confirmed_at <= $3 AND $3 < intent.expires_at
          ORDER BY target.dispatched_at ASC FOR UPDATE OF target, intent LIMIT 1`, [deviceId, bootId, bootedAt])
        const target = targetResult.rows[0]
        if (!target || typeof target.pre_boot_id !== 'string' || target.pre_boot_id.length === 0 || target.pre_boot_id === bootId) return null
        await client.query(`UPDATE reboot_intent_targets SET state = 'confirmed', observed_boot_id = $3, confirmed_at = now(), failure_code = NULL
          WHERE intent_id = $1 AND device_id = $2 AND state = 'dispatched' AND pre_boot_id IS DISTINCT FROM $3`, [target.intent_id, deviceId, bootId])
        return { intentId: target.intent_id, deviceId, operationId: target.operation_id, state: 'confirmed' }
      })
    },
  })
}
