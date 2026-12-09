#!/usr/bin/env node
/**
 * mlc-agent-rebootctl — helper root de la frontière reboot de l'agent.
 *
 * Contrat v1 (décisions (a)/(b) du lot 2) :
 *   - un seul sous-verbe : `reboot` ;
 *   - argv strictement figé : `reboot --operation-id <uuid> --intent-id <uuid>
 *     --expires-at <ISO-UTC> --device-id <uuid> --target-digest <sha256>` ;
 *     aucun argument libre, aucune unité, aucune commande issue de l'argv ;
 *   - échéance refusée si elle est atteinte ou dépassée (TTL métier de l'intent) ;
 *   - cible liée : le `deviceId` et le `targetDigest` de l'intention sont
 *     consignés dans l'ordre, donc comparables à la sélection confirmée ;
 *   - identité de boot lue AVANT l'ordre, conservée dans l'ordre, pour que la
 *     preuve post-boot soit comparable ;
 *   - ordre écrit de façon atomique (O_EXCL) dans
 *     `/var/lib/mlc-agent/reboot-orders/<operationId>.json` : un même
 *     operationId ne peut pas produire deux ordres ;
 *   - une ligne syslog avant l'action ;
 *   - sortie JSON bornée à quatre clés, échecs expurgés ;
 *   - action finale : `execFile('/usr/bin/systemctl', ['reboot'])`, jamais de
 *     shell, jamais `--no-block`, jamais d'argument transmis.
 *
 * La contrainte d'argv est portée par ce module : la règle sudoers associée ne
 * porte pas NOEXEC (sinon `systemctl` ne pourrait pas être exécuté).
 *
 * Aucune dépendance npm. Déploiement prévu : root:root, règle sudoers dédiée.
 */

import * as fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const VERB = 'reboot'
export const SYSTEMCTL = '/usr/bin/systemctl'
export const LOGGER = '/usr/bin/logger'
export const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'
export const ORDERS_DIRECTORY = '/var/lib/mlc-agent/reboot-orders'
export const HELPER_TIMEOUT_MS = 60_000
export const MAX_OUTPUT_BYTES = 16 * 1024
export const SYSLOG_TAG = 'mlc-agent-rebootctl'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/
const ARITY = 11

const ENV = Object.freeze({
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  LANG: 'C.UTF-8',
})

const EXIT_OK = 0
const EXIT_ARGUMENTS = 2
const EXIT_EXPIRED = 3
const EXIT_ORDER_CONFLICT = 4
const EXIT_BOOT_IDENTITY = 5
const EXIT_SYSLOG = 6
const EXIT_SYSTEMCTL = 7

function execFileAsync(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        reject(error)
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

function parseArguments(argv) {
  if (!Array.isArray(argv) || argv.length !== ARITY) return null
  for (const token of argv) {
    if (typeof token !== 'string') return null
  }
  const [verb, operationFlag, operationId, intentFlag, intentId, expiresFlag, expiresAt, deviceFlag, deviceId, digestFlag, targetDigest] = argv
  if (verb !== VERB
    || operationFlag !== '--operation-id'
    || intentFlag !== '--intent-id'
    || expiresFlag !== '--expires-at'
    || deviceFlag !== '--device-id'
    || digestFlag !== '--target-digest') return null
  if (!UUID.test(operationId) || !UUID.test(intentId) || !UUID.test(deviceId) || !DIGEST.test(targetDigest)) return null
  if (!ISO_UTC.test(expiresAt)) return null
  const expiration = new Date(expiresAt)
  if (Number.isNaN(expiration.getTime()) || expiration.toISOString() !== expiresAt) return null
  return Object.freeze({ operationId, intentId, expiresAt, deviceId, targetDigest })
}

async function readBootIdFromKernel() {
  const value = (await fs.readFile(BOOT_ID_PATH, 'utf8')).trim()
  if (!UUID.test(value)) throw new Error('identité de boot invalide')
  return value.toLowerCase()
}

async function writeOrder({ directory = ORDERS_DIRECTORY, record }) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const target = path.join(directory, `${record.operationId}.json`)
  // O_EXCL : la création échoue si l'ordre existe déjà, sans écraser un ordre
  // antérieur et sans fenêtre de course entre deux invocations concurrentes.
  const handle = await fs.open(target, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  return Object.freeze({ path: target })
}

async function writeSyslog(line) {
  await execFileAsync(LOGGER, ['-t', SYSLOG_TAG, line], {
    shell: false,
    timeout: HELPER_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BYTES,
    windowsHide: true,
    env: { ...ENV },
  })
}

/**
 * Fabrique le helper. Toutes les dépendances sont injectables pour les tests sur
 * doubles : aucun `systemctl`, aucun `logger` et aucun fichier réel ne sont
 * touchés quand `run`, `syslog`, `readBootId` et `createOrder` sont fournis.
 */
export function runRebootCtl({
  argv,
  now = () => new Date(),
  readBootId = readBootIdFromKernel,
  createOrder = (record) => writeOrder({ record }),
  syslog = writeSyslog,
  run = execFileAsync,
  write = (chunk) => process.stdout.write(chunk),
  helperTimeoutMs = HELPER_TIMEOUT_MS,
} = {}) {
  return Object.freeze({
    async run() {
      const parsed = parseArguments(argv)
      if (parsed === null) return { exitCode: EXIT_ARGUMENTS, stdout: null }
      if (typeof now !== 'function' || typeof readBootId !== 'function'
        || typeof createOrder !== 'function' || typeof syslog !== 'function'
        || typeof run !== 'function' || typeof write !== 'function'
        || !Number.isInteger(helperTimeoutMs) || helperTimeoutMs <= 0) {
        return { exitCode: EXIT_ARGUMENTS, stdout: null }
      }

      let reference
      try {
        reference = now()
      } catch {
        return { exitCode: EXIT_ARGUMENTS, stdout: null }
      }
      if (!(reference instanceof Date) || Number.isNaN(reference.getTime())) {
        return { exitCode: EXIT_ARGUMENTS, stdout: null }
      }
      if (new Date(parsed.expiresAt).getTime() <= reference.getTime()) {
        return { exitCode: EXIT_EXPIRED, stdout: null }
      }

      let bootIdBefore
      try {
        bootIdBefore = await readBootId()
      } catch {
        return { exitCode: EXIT_BOOT_IDENTITY, stdout: null }
      }
      if (typeof bootIdBefore !== 'string' || !UUID.test(bootIdBefore)) {
        return { exitCode: EXIT_BOOT_IDENTITY, stdout: null }
      }

      const record = Object.freeze({
        formatVersion: 1,
        operationId: parsed.operationId,
        intentId: parsed.intentId,
        deviceId: parsed.deviceId,
        targetDigest: parsed.targetDigest,
        bootIdBefore: bootIdBefore.toLowerCase(),
        expiresAt: parsed.expiresAt,
        orderedAt: reference.toISOString(),
      })
      try {
        await createOrder(record)
      } catch {
        return { exitCode: EXIT_ORDER_CONFLICT, stdout: null }
      }

      const line = `order=${record.operationId} intent=${record.intentId}`
        + ` device=${record.deviceId} boot_before=${record.bootIdBefore} expires=${record.expiresAt}`
      try {
        await syslog(line)
      } catch {
        return { exitCode: EXIT_SYSLOG, stdout: null }
      }

      try {
        await run(SYSTEMCTL, [VERB], {
          shell: false,
          timeout: helperTimeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
          env: { ...ENV },
        })
      } catch {
        return { exitCode: EXIT_SYSTEMCTL, stdout: null }
      }

      const stdout = `${JSON.stringify({
        status: 'ok',
        operationId: record.operationId,
        bootIdBefore: record.bootIdBefore,
        checkedAt: reference.toISOString(),
      })}\n`

      try {
        write(stdout)
      } catch {
        return { exitCode: EXIT_SYSTEMCTL, stdout: null }
      }
      return { exitCode: EXIT_OK, stdout }
    },
  })
}

export const REBOOTCTL = Object.freeze({
  VERB,
  SYSTEMCTL,
  LOGGER,
  BOOT_ID_PATH,
  ORDERS_DIRECTORY,
  HELPER_TIMEOUT_MS,
  MAX_OUTPUT_BYTES,
  SYSLOG_TAG,
  ARITY,
  EXIT_OK,
  EXIT_ARGUMENTS,
  EXIT_EXPIRED,
  EXIT_ORDER_CONFLICT,
  EXIT_BOOT_IDENTITY,
  EXIT_SYSLOG,
  EXIT_SYSTEMCTL,
})

async function main() {
  const helper = runRebootCtl({ argv: process.argv.slice(2) })
  const { exitCode } = await helper.run()
  process.exitCode = exitCode
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) await main()
