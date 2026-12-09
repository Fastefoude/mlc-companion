import { execFile } from 'node:child_process'

import { parseHelperArguments, HELPER_ARGUMENTS } from './helper-arguments.mjs'

const EXECUTABLE = '/usr/local/sbin/mlc-centralctl'
const STAGING_DIRECTORY = HELPER_ARGUMENTS.STAGING_DIRECTORY
const HELPER_TIMEOUT_MS = 60_000
const MAX_OUTPUT_BYTES = 16 * 1024
const OUTPUT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHA256 = /^[0-9a-f]{64}$/
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const ENV = Object.freeze({
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  LANG: 'C.UTF-8',
})

function unavailable() {
  const error = new Error('Exécution privilégiée mlc-agent indisponible.')
  error.code = 'MLC_AGENT_PRIVILEGED_UNAVAILABLE'
  return error
}

function leaseExpired() {
  const error = new Error('Lease expirée avant l’exécution privilégiée.')
  error.code = 'MLC_AGENT_PRIVILEGED_LEASE_EXPIRED'
  return error
}

function defaultRun(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr
        reject(error)
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

export function buildHelperArguments({ operationId, artifactPath, sha256, leaseExpiresAt }) {
  const argv = parseHelperArguments([
    'precheck',
    '--operation-id', operationId,
    '--artifact', artifactPath,
    '--sha256', sha256,
    '--lease-expires-at', leaseExpiresAt,
  ])
  return Object.freeze([
    'precheck',
    '--operation-id', argv.operationId,
    '--artifact', argv.artifactPath,
    '--sha256', argv.sha256,
    '--lease-expires-at', argv.leaseExpiresAt,
  ])
}

export function parseHelperResult(stdout, request) {
  return requireResult(stdout, request)
}

function requireRequest({ operationId, artifactPath, sha256, leaseExpiresAt }, stagingDirectory, now) {
  const argv = parseHelperArguments([
    'precheck',
    '--operation-id', operationId,
    '--artifact', artifactPath,
    '--sha256', sha256,
    '--lease-expires-at', leaseExpiresAt,
  ])
  if (argv.artifactPath !== `${stagingDirectory}/artifact-${argv.operationId}`) throw unavailable()

  const lease = new Date(argv.leaseExpiresAt)
  const reference = now()
  if (!(reference instanceof Date) || Number.isNaN(reference.getTime())) throw unavailable()
  if (lease.getTime() <= reference.getTime()) throw leaseExpired()

  return argv
}

function requireResult(stdout, request) {
  if (typeof stdout !== 'string' || stdout.length === 0 || stdout.length > MAX_OUTPUT_BYTES) throw unavailable()
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw unavailable()
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw unavailable()
  const keys = Object.keys(parsed).sort()
  if (keys.length !== 4 || keys[0] !== 'checkedAt' || keys[1] !== 'operationId' || keys[2] !== 'sha256' || keys[3] !== 'status') throw unavailable()
  if (parsed.status !== 'ok') throw unavailable()
  if (typeof parsed.operationId !== 'string' || !OUTPUT.test(parsed.operationId) || parsed.operationId !== request.operationId) throw unavailable()
  if (typeof parsed.sha256 !== 'string' || !SHA256.test(parsed.sha256) || parsed.sha256 !== request.sha256) throw unavailable()
  if (typeof parsed.checkedAt !== 'string' || !TIMESTAMP.test(parsed.checkedAt)) throw unavailable()
  if (Number.isNaN(new Date(parsed.checkedAt).getTime())) throw unavailable()

  return Object.freeze({
    command: request.command,
    operationId: parsed.operationId,
    sha256: parsed.sha256,
    checkedAt: parsed.checkedAt,
  })
}

export function createPrivilegedClient({
  executable = EXECUTABLE,
  stagingDirectory = STAGING_DIRECTORY,
  run = defaultRun,
  helperTimeoutMs = HELPER_TIMEOUT_MS,
  now = () => new Date(),
} = {}) {
  if (executable !== EXECUTABLE
    || typeof stagingDirectory !== 'string' || stagingDirectory !== STAGING_DIRECTORY
    || typeof run !== 'function'
    || !Number.isInteger(helperTimeoutMs) || helperTimeoutMs <= 0 || helperTimeoutMs > 300_000
    || typeof now !== 'function') throw unavailable()

  return Object.freeze({
    async runPrecheck(request = {}) {
      let argv
      try {
        argv = requireRequest(request ?? {}, stagingDirectory, now)
      } catch (error) {
        throw error?.code === 'MLC_AGENT_PRIVILEGED_LEASE_EXPIRED' ? error : unavailable()
      }

      let executed
      try {
        executed = await run(executable, [
          'precheck',
          '--operation-id', argv.operationId,
          '--artifact', argv.artifactPath,
          '--sha256', argv.sha256,
          '--lease-expires-at', argv.leaseExpiresAt,
        ], {
          shell: false,
          timeout: helperTimeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
          env: { ...ENV },
        })
      } catch {
        throw unavailable()
      }

      return requireResult(executed?.stdout, argv)
    },
  })
}
