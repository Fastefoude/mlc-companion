#!/usr/bin/env node
/**
 * mlc-centralctl — helper root de précontrôle MLC Companion.
 *
 * Contrat v1 : un seul sous-verbe `precheck`, argv positionnel figé, aucune
 * action privilégiée (pas d’apply, pas de restart), aucune écriture hors stdout.
 *
 * Déploiement : fichier root:root 0755 sous /usr/local/sbin, plus
 * `src/helper-arguments.mjs` root:root 0644 au même emplacement relatif
 * (`../src/helper-arguments.mjs`). Aucune dépendance npm.
 */

import { createHash } from 'node:crypto'
import { open as fsOpen, lstat as fsLstat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseHelperArguments, HELPER_ARGUMENTS } from '../src/helper-arguments.mjs'

const STAGING_DIRECTORY = HELPER_ARGUMENTS.STAGING_DIRECTORY
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024
const READ_CHUNK = 1024 * 1024
const AGENT_ACCOUNT = 'mlc-agent'

const EXIT_OK = 0
const EXIT_ARGUMENTS = 2
const EXIT_ARTIFACT = 3
const EXIT_DIGEST = 4
const EXIT_LEASE = 5

function stagingFromEnvironment() {
  const configured = process.env.MLC_HELPER_STAGING
  return typeof configured === 'string' && configured.length > 0 ? configured : STAGING_DIRECTORY
}

async function resolveAgentAccount(account = AGENT_ACCOUNT) {
  const passwd = await fsOpen('/etc/passwd', 'r').then((handle) => handle).catch(() => null)
  if (!passwd) throw Object.assign(new Error('compte introuvable'), { code: 'ACCOUNT_UNAVAILABLE' })
  try {
    const buffer = Buffer.alloc(64 * 1024)
    const { bytesRead } = await passwd.read(buffer, 0, buffer.length, 0)
    for (const line of buffer.subarray(0, bytesRead).toString('utf8').split('\n')) {
      const fields = line.split(':')
      if (fields.length >= 4 && fields[0] === account) {
        const uid = Number(fields[2])
        const gid = Number(fields[3])
        if (Number.isInteger(uid) && Number.isInteger(gid)) return { uid, gid }
      }
    }
    throw Object.assign(new Error('compte introuvable'), { code: 'ACCOUNT_UNAVAILABLE' })
  } finally {
    await passwd.close()
  }
}

async function digestOf(filesystem, target) {
  const handle = await filesystem.open(target)
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(READ_CHUNK)
  let position = 0
  let total = 0
  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > MAX_ARTIFACT_BYTES) throw Object.assign(new Error('artefact trop volumineux'), { code: 'TOO_LARGE' })
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
  } finally {
    await handle.close()
  }
  return { sha256: hash.digest('hex'), byteSize: total }
}

async function precheck({ filesystem, resolveAccount, now, parsed }) {
  let metadata
  try {
    metadata = await filesystem.lstat(parsed.artifactPath)
  } catch {
    return EXIT_ARTIFACT
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) return EXIT_ARTIFACT
  if (!Number.isInteger(metadata.size) || metadata.size <= 0) return EXIT_ARTIFACT
  if (metadata.size > MAX_ARTIFACT_BYTES) return EXIT_ARTIFACT

  let account
  try {
    account = await resolveAccount()
  } catch {
    return EXIT_ARTIFACT
  }
  if (!account || !Number.isInteger(account.uid) || metadata.uid !== account.uid) return EXIT_ARTIFACT

  let computed
  try {
    computed = await digestOf(filesystem, parsed.artifactPath)
  } catch {
    return EXIT_ARTIFACT
  }
  if (computed.byteSize <= 0) return EXIT_ARTIFACT
  if (computed.sha256 !== parsed.sha256) return EXIT_DIGEST

  const reference = now()
  if (!(reference instanceof Date) || Number.isNaN(reference.getTime())) return EXIT_LEASE
  if (new Date(parsed.leaseExpiresAt).getTime() <= reference.getTime()) return EXIT_LEASE

  return {
    exitCode: EXIT_OK,
    stdout: `${JSON.stringify({
      status: 'ok',
      operationId: parsed.operationId,
      sha256: computed.sha256,
      checkedAt: reference.toISOString(),
    })}\n`,
  }
}

export function runHelper({
  argv,
  filesystem,
  resolveAccount = () => resolveAgentAccount(),
  now = () => new Date(),
  write = (chunk) => process.stdout.write(chunk),
  stagingDirectory = STAGING_DIRECTORY,
} = {}) {
  return Object.freeze({
    async run() {
      let parsed
      try {
        parsed = parseHelperArguments(argv, { stagingDirectory })
      } catch {
        return { exitCode: EXIT_ARGUMENTS, stdout: null }
      }
      if (parsed.artifactPath !== `${stagingDirectory}/artifact-${parsed.operationId}`) {
        return { exitCode: EXIT_ARGUMENTS, stdout: null }
      }

      let outcome
      try {
        outcome = await precheck({ filesystem, resolveAccount, now, parsed })
      } catch {
        outcome = EXIT_ARTIFACT
      }
      if (typeof outcome === 'number') return { exitCode: outcome, stdout: null }

      try {
        write(outcome.stdout)
      } catch {
        return { exitCode: EXIT_ARTIFACT, stdout: null }
      }
      return { exitCode: EXIT_OK, stdout: outcome.stdout }
    },
  })
}

async function main() {
  const { readFile } = await import('node:fs/promises')
  const filesystem = {
    lstat: (target) => fsLstat(target),
    open: async (target) => {
      const handle = await fsOpen(target, 'r')
      return {
        read: (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
        close: () => handle.close(),
      }
    },
    readFile,
  }
  const helper = runHelper({
    argv: process.argv.slice(2),
    filesystem,
    stagingDirectory: stagingFromEnvironment(),
  })
  const { exitCode } = await helper.run()
  process.exitCode = exitCode
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) await main()
