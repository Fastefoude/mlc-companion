#!/usr/bin/env node
/**
 * mlc-agent-servicectl — helper root de contrôle du service `mlc-agent`.
 *
 * Contrat v1 (décisions D4/D5 du plan apply/restart) :
 *   - un seul sous-verbe : `restart` ;
 *   - AUCUN argument : l'unité est figée dans le code, jamais dans l'argv ;
 *   - refus si une opération non terminale est en cours ;
 *   - refus avec décision opérateur si la lease d'une opération en cours est échue ;
 *   - sortie bornée JSON à quatre clés, échecs expurgés, aucune sortie systemd brute.
 *
 * Aucune dépendance npm. Déploiement prévu : root:root, règle sudoers dédiée.
 */

import * as fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const UNIT_NAME = 'mlc-agent.service'
export const VERB = 'restart'
export const SYSTEMCTL = '/usr/bin/systemctl'
export const OPERATIONS_DIRECTORY = '/var/lib/mlc-agent/operations'
export const HELPER_TIMEOUT_MS = 60_000
export const MAX_OUTPUT_BYTES = 16 * 1024

const ACTIVE_STATES = Object.freeze(['claimed', 'staging', 'verified'])
const ENV = Object.freeze({
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  LANG: 'C.UTF-8',
})

const EXIT_OK = 0
const EXIT_ARGUMENTS = 2
const EXIT_BUSY = 6
const EXIT_OPERATOR = 7
const EXIT_SYSTEMD = 8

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

async function listOperationStatesFromDisk({ directory = OPERATIONS_DIRECTORY, filesystem = fs } = {}) {
  let entries
  try {
    entries = await filesystem.readdir(directory)
  } catch {
    return []
  }
  const states = []
  for (const entry of entries) {
    if (typeof entry !== 'string' || !entry.endsWith('.json')) continue
    try {
      const raw = await filesystem.readFile(path.join(directory, entry), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object'
        && typeof parsed.state === 'string'
        && typeof parsed.leaseExpiresAt === 'string') {
        states.push({ operationId: parsed.operationId, state: parsed.state, leaseExpiresAt: parsed.leaseExpiresAt })
      }
    } catch {
      // Un état illisible ne doit jamais autoriser un redémarrage : il est compté
      // comme opération inconnue et provoque un refus conservateur.
      states.push({ operationId: entry, state: 'unreadable', leaseExpiresAt: '' })
    }
  }
  return states
}

function classifyOperationGate(states, now) {
  if (!Array.isArray(states)) return EXIT_BUSY

  for (const candidate of states) {
    if (!candidate || typeof candidate.state !== 'string') return EXIT_BUSY
    if (candidate.state === 'unreadable') return EXIT_BUSY
    if (!ACTIVE_STATES.includes(candidate.state)) continue

    const lease = new Date(candidate.leaseExpiresAt)
    if (typeof candidate.leaseExpiresAt !== 'string' || Number.isNaN(lease.getTime())) return EXIT_OPERATOR
    if (lease.getTime() <= now.getTime()) return EXIT_OPERATOR
    return EXIT_BUSY
  }

  return EXIT_OK
}

export function runServiceCtl({
  argv,
  now = () => new Date(),
  listOperationStates = () => listOperationStatesFromDisk(),
  run = defaultRun,
  write = (chunk) => process.stdout.write(chunk),
  helperTimeoutMs = HELPER_TIMEOUT_MS,
} = {}) {
  return Object.freeze({
    async run() {
      if (!Array.isArray(argv) || argv.length !== 1 || argv[0] !== VERB) return { exitCode: EXIT_ARGUMENTS, stdout: null }
      if (typeof now !== 'function' || typeof listOperationStates !== 'function'
        || typeof run !== 'function' || typeof write !== 'function'
        || !Number.isInteger(helperTimeoutMs) || helperTimeoutMs <= 0) {
        return { exitCode: EXIT_ARGUMENTS, stdout: null }
      }

      const reference = now()
      if (!(reference instanceof Date) || Number.isNaN(reference.getTime())) {
        return { exitCode: EXIT_OPERATOR, stdout: null }
      }

      let states
      try {
        states = await listOperationStates()
      } catch {
        return { exitCode: EXIT_BUSY, stdout: null }
      }

      const gate = classifyOperationGate(states, reference)
      if (gate !== EXIT_OK) return { exitCode: gate, stdout: null }

      try {
        await run(SYSTEMCTL, [VERB, UNIT_NAME], {
          shell: false,
          timeout: helperTimeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
          env: { ...ENV },
        })
      } catch {
        return { exitCode: EXIT_SYSTEMD, stdout: null }
      }

      const stdout = `${JSON.stringify({
        status: 'ok',
        verb: VERB,
        unit: UNIT_NAME,
        checkedAt: reference.toISOString(),
      })}\n`

      try {
        write(stdout)
      } catch {
        return { exitCode: EXIT_SYSTEMD, stdout: null }
      }
      return { exitCode: EXIT_OK, stdout }
    },
  })
}

async function main() {
  const helper = runServiceCtl({ argv: process.argv.slice(2) })
  const { exitCode } = await helper.run()
  process.exitCode = exitCode
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) await main()
