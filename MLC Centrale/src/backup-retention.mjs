const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

function normalizeBackup(value) {
  if (!value || typeof value !== 'object' || typeof value.backupId !== 'string' || value.backupId.length === 0) {
    throw new Error('backupId est requis.')
  }
  let timestamp = null
  if (value.createdAt === null) {
    if (value.complete && value.verified) throw new Error('createdAt est requis pour une sauvegarde restaurable.')
  } else {
    if (typeof value.createdAt !== 'string' || !ISO_TIMESTAMP.test(value.createdAt)) {
      throw new Error('createdAt doit être un instant ISO UTC.')
    }
    timestamp = Date.parse(value.createdAt)
    if (!Number.isSafeInteger(timestamp)) throw new Error('createdAt est invalide.')
  }
  if (typeof value.complete !== 'boolean' || typeof value.verified !== 'boolean') {
    throw new Error('complete et verified doivent être booléens.')
  }
  return Object.freeze({ backupId: value.backupId, createdAt: value.createdAt, complete: value.complete, verified: value.verified, timestamp })
}

function utcDay(entry) {
  return entry.createdAt.slice(0, 10)
}

function utcMonth(entry) {
  return entry.createdAt.slice(0, 7)
}

function utcWeek(entry) {
  const date = new Date(entry.timestamp)
  const weekday = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday)
  const year = date.getUTCFullYear()
  const yearStart = Date.UTC(year, 0, 1)
  const week = Math.ceil((((Date.UTC(year, date.getUTCMonth(), date.getUTCDate()) - yearStart) / 86_400_000) + 1) / 7)
  return `${year}-W${String(week).padStart(2, '0')}`
}

function selectPeriods(entries, bucket, limit, selected) {
  const buckets = new Set()
  for (const entry of entries) {
    const period = bucket(entry)
    if (buckets.has(period)) continue
    buckets.add(period)
    selected.add(entry.backupId)
    if (buckets.size === limit) return
  }
}

export function planBackupRetention({ backups } = {}) {
  if (!Array.isArray(backups)) throw new Error('backups doit être un tableau.')
  const normalized = backups.map(normalizeBackup)
  const ids = new Set()
  for (const entry of normalized) {
    if (ids.has(entry.backupId)) throw new Error('backupId doit être unique.')
    ids.add(entry.backupId)
  }
  const ordered = [...normalized].sort((left, right) => right.timestamp - left.timestamp || right.backupId.localeCompare(left.backupId))
  const restorable = ordered.filter((entry) => entry.complete && entry.verified)
  const retainedIds = new Set(ordered.filter((entry) => !entry.complete || !entry.verified).map(({ backupId }) => backupId))
  selectPeriods(restorable, utcDay, 14, retainedIds)
  selectPeriods(restorable, utcWeek, 8, retainedIds)
  selectPeriods(restorable, utcMonth, 12, retainedIds)

  const retain = ordered.filter((entry) => retainedIds.has(entry.backupId))
  const deletable = ordered.filter((entry) => {
    if (!entry.complete || !entry.verified || retainedIds.has(entry.backupId)) return false
    return restorable.some((newer) => newer.timestamp > entry.timestamp)
  })

  return Object.freeze({
    retain: Object.freeze(retain.map(({ timestamp, ...entry }) => Object.freeze(entry))),
    deletable: Object.freeze(deletable.map(({ timestamp, ...entry }) => Object.freeze(entry))),
  })
}
