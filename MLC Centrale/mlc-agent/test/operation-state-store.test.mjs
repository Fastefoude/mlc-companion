import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperationStateStore } from '../src/operation-state-store.mjs'

const OPERATIONS_DIRECTORY = '/var/lib/mlc-agent/operations'
const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const RECORD = Object.freeze({
  formatVersion: 1,
  operationId: OPERATION_ID,
  leaseExpiresAt: '2030-01-15T12:00:00.000Z',
  adapter: 'companion-runtime',
  action: 'precheck',
  state: 'verified',
  updatedAt: '2030-01-15T11:45:00.000Z',
})

function memoryFilesystem(initial = {}) {
  const files = new Map(Object.entries(initial))
  const calls = []
  return {
    calls,
    files,
    async mkdir(path, options) {
      calls.push(['mkdir', path, options])
      if (options?.recursive && files.has(path)) return
      if (files.has(path)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
      files.set(path, null)
    },
    async writeFile(path, contents, options) {
      calls.push(['writeFile', path, contents, options])
      if (options?.flag === 'wx' && files.has(path)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
      files.set(path, contents)
    },
    async rename(from, to) {
      calls.push(['rename', from, to])
      if (!files.has(from)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      files.set(to, files.get(from))
      files.delete(from)
    },
    async readFile(path, encoding) {
      calls.push(['readFile', path, encoding])
      if (!files.has(path) || files.get(path) === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return files.get(path)
    },
    async readdir(path) {
      calls.push(['readdir', path])
      const prefix = `${path}/`
      const names = [...files.keys()]
        .filter((entry) => entry.startsWith(prefix) && !entry.slice(prefix.length).includes('/'))
        .map((entry) => entry.slice(prefix.length))
      if (names.length === 0 && !files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return names
    },
    async rm(path, options) {
      calls.push(['rm', path, options])
      for (const entry of [...files.keys()]) {
        if (entry === path || entry.startsWith(`${path}/`)) files.delete(entry)
      }
    },
  }
}

test('save publie l état d opération par staging puis rename atomique en 0600', async () => {
  const filesystem = memoryFilesystem()
  const store = createOperationStateStore({ filesystem, createId: () => 'fixture' })

  const saved = await store.save({ ...RECORD })
  assert.deepEqual(saved, RECORD)

  const staging = `${OPERATIONS_DIRECTORY}.staging-fixture`
  assert.deepEqual(filesystem.calls, [
    ['mkdir', OPERATIONS_DIRECTORY, { recursive: true, mode: 0o700 }],
    ['mkdir', `${OPERATIONS_DIRECTORY}/${OPERATION_ID}.lock`, { mode: 0o700 }],
    ['readFile', `${OPERATIONS_DIRECTORY}/${OPERATION_ID}.json`, 'utf8'],
    ['mkdir', staging, { mode: 0o700 }],
    ['writeFile', `${staging}/${OPERATION_ID}.json`, `${JSON.stringify(RECORD, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' }],
    ['rename', `${staging}/${OPERATION_ID}.json`, `${OPERATIONS_DIRECTORY}/${OPERATION_ID}.json`],
    ['rm', staging, { recursive: true, force: true }],
    ['rm', `${OPERATIONS_DIRECTORY}/${OPERATION_ID}.lock`, { recursive: true, force: true }],
  ])
})

test('load retourne l état gelé, null si absent et refuse un contenu hors contrat', async () => {
  const filesystem = memoryFilesystem({
    [`${OPERATIONS_DIRECTORY}/${OPERATION_ID}.json`]: `${JSON.stringify(RECORD)}\n`,
  })
  const store = createOperationStateStore({ filesystem })

  assert.deepEqual(await store.load(OPERATION_ID), RECORD)
  assert.equal(await store.load('33333333-3333-4333-8333-333333333333'), null)

  for (const contents of [
    '{"secret":"ne-fuite-pas"',
    JSON.stringify({ ...RECORD, state: 'installing-brutal' }),
    JSON.stringify({ ...RECORD, formatVersion: 2 }),
    JSON.stringify({ ...RECORD, extra: 'interdit' }),
    JSON.stringify({ ...RECORD, operationId: '33333333-3333-4333-8333-333333333333' }),
    JSON.stringify({ ...RECORD, leaseExpiresAt: 'demain' }),
  ]) {
    filesystem.files.set(`${OPERATIONS_DIRECTORY}/${OPERATION_ID}.json`, contents)
    await assert.rejects(store.load(OPERATION_ID), (error) => {
      assert.equal(error.code, 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE')
      assert.equal(error.message, 'État d’opération mlc-agent indisponible.')
      assert.doesNotMatch(String(error.stack), /ne-fuite-pas|installing-brutal/)
      return true
    })
  }
})

test('save refuse un identifiant, un état, un adaptateur ou une échéance invalides avant toute écriture', async () => {
  const filesystem = memoryFilesystem()
  const store = createOperationStateStore({ filesystem })

  for (const fixture of [
    { ...RECORD, operationId: 'pas-un-uuid' },
    { ...RECORD, state: 'inconnu' },
    { ...RECORD, adapter: 'Shell Libre' },
    { ...RECORD, action: 'rm -rf /' },
    { ...RECORD, leaseExpiresAt: '2030-01-15' },
    { ...RECORD, updatedAt: 42 },
    { ...RECORD, formatVersion: 2 },
  ]) {
    await assert.rejects(store.save(fixture), { code: 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE' })
  }
  assert.deepEqual(filesystem.calls, [])
})

test('save nettoie le staging lorsqu une étape de publication échoue', async () => {
  const filesystem = memoryFilesystem()
  filesystem.rename = async (from, to) => {
    filesystem.calls.push(['rename', from, to])
    throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
  }
  const store = createOperationStateStore({ filesystem, createId: () => 'echec' })

  await assert.rejects(store.save({ ...RECORD }), { code: 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE' })
  assert.deepEqual(filesystem.calls.slice(-2), [
    ['rm', `${OPERATIONS_DIRECTORY}.staging-echec`, { recursive: true, force: true }],
    ['rm', `${OPERATIONS_DIRECTORY}/${OPERATION_ID}.lock`, { recursive: true, force: true }],
  ])
})

test('list inventorie exhaustivement les fichiers d état ou échoue fermé', async () => {
  const secondId = '33333333-3333-4333-8333-333333333333'
  const filesystem = memoryFilesystem({
    [`${OPERATIONS_DIRECTORY}/${OPERATION_ID}.json`]: JSON.stringify(RECORD),
    [`${OPERATIONS_DIRECTORY}/${secondId}.json`]: JSON.stringify({ ...RECORD, operationId: secondId, state: 'done' }),
  })
  const store = createOperationStateStore({ filesystem })
  assert.deepEqual(await store.list(), [RECORD, { ...RECORD, operationId: secondId, state: 'done' }])

  filesystem.files.set(`${OPERATIONS_DIRECTORY}/unknown.tmp`, 'incomplete')
  await assert.rejects(store.list(), { code: 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE' })

  const absent = createOperationStateStore({ filesystem: memoryFilesystem() })
  assert.deepEqual(await absent.list(), [])
})

test('save refuse de remplacer un état existant sans transition explicitement autorisée', async () => {
  const filesystem = memoryFilesystem()
  const store = createOperationStateStore({ filesystem, createId: (() => {
    let sequence = 0
    return () => `collision-${++sequence}`
  })() })

  await store.save({ ...RECORD, state: 'staging' })
  await assert.rejects(store.save({ ...RECORD, state: 'claimed' }), { code: 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE' })
  assert.equal((await store.load(OPERATION_ID)).state, 'staging')
})

test('save sérialise les écrivains concurrents et autorise seulement la transition attendue', async () => {
  const filesystem = memoryFilesystem()
  let releaseFirstWriter
  const firstWriterEntered = new Promise((resolve) => { releaseFirstWriter = resolve })
  const originalWrite = filesystem.writeFile
  filesystem.writeFile = async (path, contents, options) => {
    await originalWrite(path, contents, options)
    if (path.includes('first')) {
      releaseFirstWriter()
      await new Promise((resolve) => { filesystem.releaseFirstWriter = resolve })
    }
  }
  const store = createOperationStateStore({ filesystem, createId: (() => {
    let sequence = 0
    return () => (sequence++ === 0 ? 'first' : 'second')
  })() })

  const first = store.save({ ...RECORD, state: 'claimed' })
  await firstWriterEntered
  await assert.rejects(store.save({ ...RECORD, state: 'staging' }), { code: 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE' })
  filesystem.releaseFirstWriter()
  await first

  await store.save({ ...RECORD, state: 'verified' }, { expectedState: 'claimed' })
  assert.equal((await store.load(OPERATION_ID)).state, 'verified')
})
