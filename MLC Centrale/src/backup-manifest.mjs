const SHA256 = /^[a-f0-9]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MIGRATION = /^[0-9]{3}_[a-z0-9_]+\.sql$/

function requireSha256(value, field) {
  if (typeof value !== 'string' || !SHA256.test(value)) throw new Error(`${field} doit être un SHA-256 hexadécimal minuscule.`)
}

function requireByteSize(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${field} doit être un entier positif.`)
}

function requireUtcInstant(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(`${field} doit être un instant ISO UTC valide.`)
  }
}

function rejectUnexpectedKeys(value, keys, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !keys.has(key))) {
    throw new Error(`${field} contient un champ interdit.`)
  }
}

function normalizeDump(dump) {
  rejectUnexpectedKeys(dump, new Set(['sha256', 'byteSize']), 'dump')
  requireSha256(dump.sha256, 'dump.sha256')
  requireByteSize(dump.byteSize, 'dump.byteSize')
  return Object.freeze({ sha256: dump.sha256, byteSize: dump.byteSize })
}

function normalizeArtifacts(artifacts) {
  if (!Array.isArray(artifacts)) throw new Error('artifacts doit être un tableau.')
  const ids = new Set()
  return Object.freeze(artifacts.map((artifact) => {
    rejectUnexpectedKeys(artifact, new Set(['artifactId', 'storageKey', 'sha256', 'byteSize']), 'artifact')
    if (typeof artifact.artifactId !== 'string' || !UUID.test(artifact.artifactId)) {
      throw new Error('artifactId doit être un UUID.')
    }
    if (ids.has(artifact.artifactId)) throw new Error('artifactId doit être unique dans le manifeste.')
    ids.add(artifact.artifactId)
    requireSha256(artifact.storageKey, 'storageKey')
    requireSha256(artifact.sha256, 'artifact.sha256')
    requireByteSize(artifact.byteSize, 'artifact.byteSize')
    if (artifact.storageKey !== artifact.sha256) throw new Error('storageKey doit correspondre au SHA-256 immuable de l’artefact.')
    return Object.freeze({
      artifactId: artifact.artifactId,
      storageKey: artifact.storageKey,
      sha256: artifact.sha256,
      byteSize: artifact.byteSize,
    })
  }).sort((left, right) => left.artifactId.localeCompare(right.artifactId)))
}

function normalizeCaMaterial(value, field) {
  rejectUnexpectedKeys(value, new Set(['sha256', 'byteSize', 'publicKeySha256']), field)
  requireSha256(value.sha256, `${field}.sha256`)
  requireByteSize(value.byteSize, `${field}.byteSize`)
  requireSha256(value.publicKeySha256, `${field}.publicKeySha256`)
  return Object.freeze({
    sha256: value.sha256,
    byteSize: value.byteSize,
    publicKeySha256: value.publicKeySha256,
  })
}

function normalizeEnrollmentCa(enrollmentCa) {
  rejectUnexpectedKeys(enrollmentCa, new Set(['certificate', 'privateKey']), 'enrollmentCa')
  return Object.freeze({
    certificate: normalizeCaMaterial(enrollmentCa.certificate, 'enrollmentCa.certificate'),
    privateKey: normalizeCaMaterial(enrollmentCa.privateKey, 'enrollmentCa.privateKey'),
  })
}

function normalizeManifest(value, formatVersion) {
  const keys = formatVersion === 1
    ? new Set(['formatVersion', 'backupId', 'migrationNames', 'dump', 'artifacts'])
    : formatVersion === 2
      ? new Set(['formatVersion', 'backupId', 'createdAt', 'migrationNames', 'dump', 'artifacts'])
      : new Set(['formatVersion', 'backupId', 'createdAt', 'migrationNames', 'dump', 'artifacts', 'enrollmentCa'])
  rejectUnexpectedKeys(value, keys, 'manifeste')
  if (value.formatVersion !== formatVersion) throw new Error('formatVersion de manifeste invalide.')
  if (typeof value.backupId !== 'string' || !UUID.test(value.backupId)) throw new Error('backupId doit être un UUID.')
  if (!Array.isArray(value.migrationNames) || value.migrationNames.length === 0 || value.migrationNames.some((name) => typeof name !== 'string' || !MIGRATION.test(name))) {
    throw new Error('migrationNames doit contenir des noms de migration valides.')
  }
  if (new Set(value.migrationNames).size !== value.migrationNames.length) throw new Error('migrationNames ne doit pas contenir de doublon.')
  const normalized = {
    formatVersion,
    backupId: value.backupId,
    migrationNames: Object.freeze([...value.migrationNames]),
    dump: normalizeDump(value.dump),
    artifacts: normalizeArtifacts(value.artifacts),
  }
  if (formatVersion >= 2) {
    requireUtcInstant(value.createdAt, 'createdAt')
    normalized.createdAt = value.createdAt
  }
  if (formatVersion === 3) normalized.enrollmentCa = normalizeEnrollmentCa(value.enrollmentCa)
  return Object.freeze(normalized)
}

export function createBackupManifest({ backupId, createdAt, migrationNames, dump, artifacts, enrollmentCa } = {}) {
  if (enrollmentCa === undefined) {
    return normalizeManifest({ formatVersion: 2, backupId, createdAt, migrationNames, dump, artifacts }, 2)
  }
  return normalizeManifest({ formatVersion: 3, backupId, createdAt, migrationNames, dump, artifacts, enrollmentCa }, 3)
}

export function parseBackupManifest(serializedManifest) {
  if (!Buffer.isBuffer(serializedManifest)) throw new Error('serializedManifest doit être un Buffer.')
  let value
  try {
    value = JSON.parse(serializedManifest.toString('utf8'))
  } catch {
    throw new Error('Le manifeste JSON est invalide.')
  }
  if (value?.formatVersion === 1) return normalizeManifest(value, 1)
  if (value?.formatVersion === 2) return normalizeManifest(value, 2)
  if (value?.formatVersion === 3) return normalizeManifest(value, 3)
  throw new Error('Version de manifeste non prise en charge.')
}
