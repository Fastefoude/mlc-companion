import * as fs from 'node:fs/promises'
import path from 'node:path'

const IDENTITY_DIRECTORY = '/var/lib/mlc-agent/identity'
const DEFAULT_KEEP = 2
const MAX_KEEP = 32
const FILES = Object.freeze(['private-key.pem', 'client-certificate.pem', 'ca-certificate.pem'])

function unavailable() {
  const error = new Error('Purge des identités mlc-agent indisponible.')
  error.code = 'MLC_AGENT_IDENTITY_RETENTION_UNAVAILABLE'
  return error
}

function requireConfiguration({ filesystem, identityDirectory, keep }) {
  if (!filesystem || typeof filesystem.readdir !== 'function' || typeof filesystem.lstat !== 'function'
    || typeof filesystem.readFile !== 'function' || typeof filesystem.rm !== 'function') throw unavailable()
  if (typeof identityDirectory !== 'string' || identityDirectory !== IDENTITY_DIRECTORY) throw unavailable()
  if (!Number.isInteger(keep) || keep < 0 || keep > MAX_KEEP) throw unavailable()
  return { baseName: path.posix.basename(identityDirectory), parent: path.posix.dirname(identityDirectory) }
}

async function describe(filesystem, target) {
  const stat = await filesystem.lstat(target)
  if (stat.isSymbolicLink() || !stat.isDirectory()) return null
  const mtimeMs = stat.mtimeMs
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs)) return null
  return { target, mtimeMs }
}

async function isComplete(filesystem, target) {
  for (const name of FILES) {
    const contents = await filesystem.readFile(path.posix.join(target, name), 'utf8')
    if (typeof contents !== 'string' || contents.length === 0) return false
  }
  return true
}

export function createIdentityRetention({
  filesystem = fs,
  identityDirectory = IDENTITY_DIRECTORY,
  keep = DEFAULT_KEEP,
} = {}) {
  return Object.freeze({
    async purge() {
      const { baseName, parent } = requireConfiguration({ filesystem, identityDirectory, keep })
      const prefix = `${baseName}.previous-`

      let entries
      try {
        entries = await filesystem.readdir(parent)
      } catch {
        throw unavailable()
      }
      if (!Array.isArray(entries)) throw unavailable()

      const skipped = []
      const candidates = []
      for (const name of entries) {
        if (typeof name !== 'string' || !name.startsWith(prefix) || name.length === prefix.length) continue
        const target = path.posix.join(parent, name)
        let described = null
        try {
          described = await describe(filesystem, target)
        } catch {
          described = null
        }
        if (described === null) {
          skipped.push(name)
          continue
        }
        candidates.push({ name, ...described })
      }

      candidates.sort((left, right) => right.mtimeMs - left.mtimeMs)

      const removed = []
      for (const candidate of candidates.slice(keep)) {
        try {
          if (!await isComplete(filesystem, candidate.target)) {
            skipped.push(candidate.name)
            continue
          }
        } catch {
          skipped.push(candidate.name)
          continue
        }
        try {
          await filesystem.rm(candidate.target, { recursive: true, force: true })
          removed.push(candidate.name)
        } catch {
          skipped.push(candidate.name)
        }
      }

      return Object.freeze({
        removed: Object.freeze(removed),
        kept: Object.freeze(candidates.slice(0, keep).map((candidate) => candidate.name)),
        skipped: Object.freeze(skipped),
      })
    },
  })
}
