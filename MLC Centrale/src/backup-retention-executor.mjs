import { lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { planBackupRetention } from './backup-retention.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DELETE_CONFIRMATION = 'DELETE_MLC_BACKUPS'

function incomplete(backupId) {
  return { backupId, createdAt: null, complete: false, verified: false }
}

function assertRoot(rootPath, metadata) {
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error('MLC_BACKUP_ROOT doit être un répertoire réel.')
  }
  return rootPath
}

function isDirectChild(rootPath, childPath) {
  const relative = path.relative(rootPath, childPath)
  return relative.length > 0 && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
}

function normalizeInspection(backupId, value) {
  if (!value || typeof value !== 'object' || value.backupId !== backupId) return incomplete(backupId)
  return {
    backupId,
    createdAt: value.createdAt,
    complete: value.complete,
    verified: value.verified,
  }
}

function freezePlan(plan) {
  return Object.freeze({
    retain: Object.freeze(plan.retain.map((entry) => Object.freeze({ ...entry }))),
    deletable: Object.freeze(plan.deletable.map((entry) => Object.freeze({ ...entry }))),
  })
}

export function createBackupRetentionExecutor({
  verifier,
  retentionPlanner = planBackupRetention,
  filesystem = { lstat, readdir, rm },
} = {}) {
  if (!verifier || typeof verifier.inspect !== 'function') throw new Error('verifier.inspect est requis.')
  if (typeof retentionPlanner !== 'function') throw new Error('retentionPlanner doit être une fonction.')
  if (!filesystem || typeof filesystem.lstat !== 'function' || typeof filesystem.readdir !== 'function' || typeof filesystem.rm !== 'function') {
    throw new Error('filesystem doit fournir lstat, readdir et rm.')
  }

  async function scan(backupRoot) {
    const rootPath = path.resolve(backupRoot)
    assertRoot(rootPath, await filesystem.lstat(rootPath))
    const entries = await filesystem.readdir(rootPath, { withFileTypes: true })
    const backupIds = entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && UUID.test(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right))

    const inspected = []
    for (const backupId of backupIds) {
      const backupDirectory = path.join(rootPath, backupId)
      try {
        inspected.push(normalizeInspection(backupId, await verifier.inspect({ backupDirectory })))
      } catch {
        inspected.push(incomplete(backupId))
      }
    }

    const plan = freezePlan(retentionPlanner({ backups: inspected }))
    return Object.freeze({ rootPath, inspected: Object.freeze(inspected.map((entry) => Object.freeze(entry))), plan })
  }

  return Object.freeze({
    async execute({ backupRoot, apply = false, confirmation } = {}) {
      if (typeof backupRoot !== 'string' || backupRoot.length === 0) throw new Error('backupRoot est requis.')
      if (typeof apply !== 'boolean') throw new Error('apply doit être booléen.')
      if (apply && confirmation !== DELETE_CONFIRMATION) {
        throw new Error('La suppression exige une confirmation explicite.')
      }

      const initial = await scan(backupRoot)
      const plannedIds = initial.plan.deletable.map(({ backupId }) => backupId)
      const deleted = []
      const skipped = []

      if (apply) {
        for (const backupId of plannedIds) {
          const fresh = await scan(backupRoot)
          const stillDeletable = fresh.plan.deletable.some((entry) => entry.backupId === backupId)
          if (!stillDeletable) {
            skipped.push(backupId)
            continue
          }
          const backupDirectory = path.join(fresh.rootPath, backupId)
          if (!isDirectChild(fresh.rootPath, backupDirectory)) {
            skipped.push(backupId)
            continue
          }
          try {
            const metadata = await filesystem.lstat(backupDirectory)
            if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
              skipped.push(backupId)
              continue
            }
            await filesystem.rm(backupDirectory, { recursive: true, force: false, maxRetries: 0 })
            deleted.push(backupId)
          } catch {
            skipped.push(backupId)
          }
        }
      }

      return Object.freeze({
        apply,
        inspected: initial.inspected,
        retain: initial.plan.retain,
        deletable: initial.plan.deletable,
        deleted: Object.freeze(deleted),
        skipped: Object.freeze(skipped),
      })
    },
  })
}
