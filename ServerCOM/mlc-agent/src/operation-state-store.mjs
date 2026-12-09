import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'

const OPERATIONS_DIRECTORY = '/var/lib/mlc-agent/operations'
const FORMAT_VERSION = 1
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SLUG = /^[a-z][a-z0-9-]{0,63}$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/
const NONCE = /^[A-Za-z0-9_-]{16,160}$/
const STATES = Object.freeze(new Set([
  'claimed',
  'staging',
  'verified',
  'awaiting-privileged-action',
  'execution-unknown',
  'dispatched',
  'installing',
  'restarting',
  'verifying-result',
  'done',
  'failed',
  'stopped-lease-lost',
]))
const FIELDS = 'action,adapter,formatVersion,leaseExpiresAt,operationId,state,updatedAt'
const REBOOT_FIELDS = 'action,adapter,deviceId,executionNonce,expiresAt,formatVersion,intentId,kind,leaseExpiresAt,operationId,state,targetDigest,updatedAt'

function unavailable() {
  const error = new Error('État d’opération mlc-agent indisponible.')
  error.code = 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE'
  return error
}

function isIsoUtc(value) {
  return typeof value === 'string' && ISO_UTC.test(value) && !Number.isNaN(Date.parse(value))
}

function normalize(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable()
  const reboot = value.kind === 'reboot'
  if (Object.keys(value).sort().join(',') !== (reboot ? REBOOT_FIELDS : FIELDS)) throw unavailable()
  if (value.formatVersion !== FORMAT_VERSION) throw unavailable()
  if (typeof value.operationId !== 'string' || !UUID.test(value.operationId)) throw unavailable()
  if (typeof value.adapter !== 'string' || !SLUG.test(value.adapter)) throw unavailable()
  if (typeof value.action !== 'string' || !SLUG.test(value.action)) throw unavailable()
  if (typeof value.state !== 'string' || !STATES.has(value.state)) throw unavailable()
  if (!isIsoUtc(value.leaseExpiresAt) || !isIsoUtc(value.updatedAt)) throw unavailable()
  if (reboot && (typeof value.intentId !== 'string' || !UUID.test(value.intentId)
    || typeof value.deviceId !== 'string' || !UUID.test(value.deviceId)
    || typeof value.executionNonce !== 'string' || !NONCE.test(value.executionNonce)
    || !isIsoUtc(value.expiresAt) || !DIGEST.test(value.targetDigest))) throw unavailable()
  return Object.freeze({
    formatVersion: FORMAT_VERSION,
    ...(reboot ? { kind: 'reboot', intentId: value.intentId, deviceId: value.deviceId, executionNonce: value.executionNonce, expiresAt: value.expiresAt, targetDigest: value.targetDigest } : {}),
    operationId: value.operationId,
    leaseExpiresAt: value.leaseExpiresAt,
    adapter: value.adapter,
    action: value.action,
    state: value.state,
    updatedAt: value.updatedAt,
  })
}

function requireOperationId(operationId) {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) throw unavailable()
  return operationId
}

export function createOperationStateStore({
  filesystem = fs,
  operationsDirectory = OPERATIONS_DIRECTORY,
  createId = randomUUID,
} = {}) {
  if (!filesystem || typeof filesystem.mkdir !== 'function' || typeof filesystem.writeFile !== 'function'
    || typeof filesystem.rename !== 'function' || typeof filesystem.readFile !== 'function'
    || typeof filesystem.readdir !== 'function' || typeof filesystem.rm !== 'function' || typeof operationsDirectory !== 'string'
    || operationsDirectory !== OPERATIONS_DIRECTORY || typeof createId !== 'function') throw unavailable()

  return Object.freeze({
    async save(record, { expectedState = null } = {}) {
      const normalized = normalize(record)
      if (expectedState !== null && (typeof expectedState !== 'string' || !STATES.has(expectedState))) throw unavailable()
      const stageId = createId()
      if (typeof stageId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(stageId)) throw unavailable()
      const stagingDirectory = `${operationsDirectory}.staging-${stageId}`
      const target = `${operationsDirectory}/${normalized.operationId}.json`
      const lockDirectory = `${operationsDirectory}/${normalized.operationId}.lock`
      let lockHeld = false
      try {
        await filesystem.mkdir(operationsDirectory, { recursive: true, mode: 0o700 })
        await filesystem.mkdir(lockDirectory, { mode: 0o700 })
        lockHeld = true
        let current = null
        try {
          const contents = await filesystem.readFile(target, 'utf8')
          current = normalize(JSON.parse(contents))
          if (current.operationId !== normalized.operationId) throw unavailable()
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        if ((expectedState === null && current !== null)
          || (expectedState !== null && (!current || current.state !== expectedState))) throw unavailable()
        await filesystem.mkdir(stagingDirectory, { mode: 0o700 })
        const stagingFile = `${stagingDirectory}/${normalized.operationId}.json`
        await filesystem.writeFile(stagingFile, `${JSON.stringify(normalized, null, 2)}\n`, {
          encoding: 'utf8', mode: 0o600, flag: 'wx',
        })
        await filesystem.rename(stagingFile, target)
        await filesystem.rm(stagingDirectory, { recursive: true, force: true })
        await filesystem.rm(lockDirectory, { recursive: true, force: true })
        lockHeld = false
        return normalized
      } catch {
        await filesystem.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {})
        if (lockHeld) await filesystem.rm(lockDirectory, { recursive: true, force: true }).catch(() => {})
        throw unavailable()
      }
    },

    async load(operationId) {
      const id = requireOperationId(operationId)
      let contents
      try {
        contents = await filesystem.readFile(`${operationsDirectory}/${id}.json`, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') return null
        throw unavailable()
      }
      try {
        const parsed = JSON.parse(contents)
        const normalized = normalize(parsed)
        if (normalized.operationId !== id) throw unavailable()
        return normalized
      } catch (error) {
        if (error?.code === 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE') throw error
        throw unavailable()
      }
    },

    async list() {
      let names
      try {
        names = await filesystem.readdir(operationsDirectory)
      } catch (error) {
        if (error?.code === 'ENOENT') return Object.freeze([])
        throw unavailable()
      }
      if (!Array.isArray(names)) throw unavailable()
      const identifiers = names.map((name) => {
        if (typeof name !== 'string' || !name.endsWith('.json')) throw unavailable()
        return requireOperationId(name.slice(0, -'.json'.length))
      }).sort()
      try {
        const records = await Promise.all(identifiers.map((operationId) => this.load(operationId)))
        if (records.some((record) => record === null)) throw unavailable()
        return Object.freeze(records)
      } catch (error) {
        if (error?.code === 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
  })
}
