import path from 'node:path'

const STAGING_DIRECTORY = '/var/lib/mlc-agent/staging'
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHA256 = /^[0-9a-f]{64}$/
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const ARITY = 9

function invalid() {
  const error = new Error('Arguments mlc-centralctl invalides.')
  error.code = 'MLC_CENTRALCTL_ARGUMENTS_INVALID'
  return error
}

function requireTimestamp(value) {
  if (typeof value !== 'string' || !TIMESTAMP.test(value)) throw invalid()
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) throw invalid()
  return value
}

function requireArtifactPath(value, operationId) {
  if (typeof value !== 'string' || !path.posix.isAbsolute(value)) throw invalid()
  if (value !== path.posix.join(STAGING_DIRECTORY, `artifact-${operationId}`)) throw invalid()
  return value
}

export function parseHelperArguments(argv, { stagingDirectory = STAGING_DIRECTORY } = {}) {
  if (typeof stagingDirectory !== 'string' || stagingDirectory !== STAGING_DIRECTORY) throw invalid()
  if (!Array.isArray(argv) || argv.length !== ARITY) throw invalid()
  for (const token of argv) {
    if (typeof token !== 'string') throw invalid()
  }

  const [command, idFlag, operationId, artifactFlag, artifactPath, shaFlag, sha256, leaseFlag, leaseExpiresAt] = argv
  if (command !== 'precheck'
    || idFlag !== '--operation-id'
    || artifactFlag !== '--artifact'
    || shaFlag !== '--sha256'
    || leaseFlag !== '--lease-expires-at') throw invalid()
  if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId)) throw invalid()
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) throw invalid()

  return Object.freeze({
    command,
    operationId,
    artifactPath: requireArtifactPath(artifactPath, operationId),
    sha256,
    leaseExpiresAt: requireTimestamp(leaseExpiresAt),
  })
}

export const HELPER_ARGUMENTS = Object.freeze({
  STAGING_DIRECTORY,
  ARITY,
})
