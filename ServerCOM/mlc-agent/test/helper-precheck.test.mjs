import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { runHelper } from '../helper/mlc-centralctl.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HELPER = path.join(HERE, '..', 'helper', 'mlc-centralctl.mjs')
const STAGING = '/var/lib/mlc-agent/staging'
const OPERATION_ID = '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a1111'
const ARTIFACT = `${STAGING}/artifact-${OPERATION_ID}`
const NOW = new Date('2030-01-15T11:55:00.000Z')
const LEASE = '2030-01-15T12:30:00.000Z'
const AGENT_UID = 4242

function payload() {
  const { privateKey } = generateKeyPairSync('ed25519')
  return privateKey.export({ type: 'pkcs8', format: 'pem' })
}

function sha256Of(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

function argvFor({ artifact = ARTIFACT, sha256 = 'a'.repeat(64), leaseExpiresAt = LEASE } = {}) {
  return [
    'precheck',
    '--operation-id', OPERATION_ID,
    '--artifact', artifact,
    '--sha256', sha256,
    '--lease-expires-at', leaseExpiresAt,
  ]
}

async function workspace(prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`))
  const staging = path.join(root, 'staging')
  await fs.mkdir(staging, { mode: 0o700, recursive: true })
  return {
    root,
    artifactFile: path.join(staging, `artifact-${OPERATION_ID}`),
    dispose: () => fs.rm(root, { recursive: true, force: true }),
  }
}

function filesystemFor(root, { ownerUid = AGENT_UID } = {}) {
  const map = (target) => path.join(root, path.relative('/var/lib/mlc-agent', target))
  return {
    async lstat(target) {
      const stat = await fs.lstat(map(target))
      return {
        isFile: () => stat.isFile(),
        isSymbolicLink: () => stat.isSymbolicLink(),
        size: stat.size,
        uid: ownerUid,
      }
    },
    async open(target) {
      const handle = await fs.open(map(target), 'r')
      return {
        read: (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
        close: () => handle.close(),
      }
    },
  }
}

function execute(root, { argv = argvFor(), ownerUid = AGENT_UID, now = NOW } = {}) {
  const written = []
  const helper = runHelper({
    argv,
    filesystem: filesystemFor(root, { ownerUid }),
    resolveAccount: () => ({ uid: AGENT_UID, gid: AGENT_UID }),
    now: () => now,
    write: (chunk) => { written.push(chunk) },
    stagingDirectory: STAGING,
  })
  return { helper, written }
}

function realRun(artifactFile, sha256) {
  return new Promise((resolve) => {
    execFile(process.execPath, [HELPER, ...argvFor({ sha256 })], {
      shell: false,
      timeout: 20_000,
      windowsHide: true,
      env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8', MLC_HELPER_STAGING: path.dirname(artifactFile) },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr }))
  })
}

test('le helper refuse un argv hors contrat sans rien écrire', async () => {
  const written = []
  const helper = runHelper({
    argv: ['apply', '--operation-id', OPERATION_ID],
    filesystem: {},
    resolveAccount: () => ({ uid: AGENT_UID, gid: AGENT_UID }),
    now: () => NOW,
    write: (chunk) => { written.push(chunk) },
    stagingDirectory: STAGING,
  })

  assert.deepEqual(await helper.run(), { exitCode: 2, stdout: null })
  assert.deepEqual(written, [])
})

test('le helper calcule le SHA-256 réel et n écrit qu un JSON à quatre clés', async () => {
  const area = await workspace('mlc-helper-ok')
  try {
    const body = payload()
    await fs.writeFile(area.artifactFile, body, { mode: 0o600 })
    const sha256 = sha256Of(body)

    const { helper, written } = execute(area.root, { argv: argvFor({ sha256 }) })
    const outcome = await helper.run()

    assert.deepEqual(outcome, { exitCode: 0, stdout: written[0] })
    assert.equal(written.length, 1)
    assert.equal(written[0].endsWith('\n'), true)
    const parsed = JSON.parse(written[0])
    assert.deepEqual(Object.keys(parsed).sort(), ['checkedAt', 'operationId', 'sha256', 'status'])
    assert.deepEqual(parsed, {
      status: 'ok',
      operationId: OPERATION_ID,
      sha256,
      checkedAt: NOW.toISOString(),
    })
  } finally {
    await area.dispose()
  }
})

test('le helper refuse un artefact absent, vide ou d un autre propriétaire', async () => {
  const area = await workspace('mlc-helper-artifact')
  try {
    const absent = execute(area.root)
    assert.deepEqual(await absent.helper.run(), { exitCode: 3, stdout: null })
    assert.deepEqual(absent.written, [])

    await fs.writeFile(area.artifactFile, '', { mode: 0o600 })
    const empty = execute(area.root)
    assert.deepEqual(await empty.helper.run(), { exitCode: 3, stdout: null })

    await fs.writeFile(area.artifactFile, payload(), { mode: 0o600 })
    const foreign = execute(area.root, { ownerUid: 0 })
    assert.deepEqual(await foreign.helper.run(), { exitCode: 3, stdout: null })
  } finally {
    await area.dispose()
  }
})

test('le helper refuse un artefact qui est un lien symbolique', async () => {
  const area = await workspace('mlc-helper-link')
  try {
    const body = payload()
    await fs.writeFile(area.artifactFile, body, { mode: 0o600 })
    const asLink = {
      ...filesystemFor(area.root),
      async lstat() {
        return { isFile: () => false, isSymbolicLink: () => true, size: body.length, uid: AGENT_UID }
      },
    }
    const helper = runHelper({
      argv: argvFor({ sha256: sha256Of(body) }),
      filesystem: asLink,
      resolveAccount: () => ({ uid: AGENT_UID, gid: AGENT_UID }),
      now: () => NOW,
      write: () => { throw new Error('aucune écriture attendue') },
      stagingDirectory: STAGING,
    })
    assert.deepEqual(await helper.run(), { exitCode: 3, stdout: null })
  } finally {
    await area.dispose()
  }
})

test('le helper refuse un SHA-256 divergent puis une lease échue', async () => {
  const area = await workspace('mlc-helper-mismatch')
  try {
    const body = payload()
    await fs.writeFile(area.artifactFile, body, { mode: 0o600 })
    const sha256 = sha256Of(body)

    const mismatch = execute(area.root, { argv: argvFor({ sha256: 'f'.repeat(64) }) })
    assert.deepEqual(await mismatch.helper.run(), { exitCode: 4, stdout: null })

    const expired = execute(area.root, {
      argv: argvFor({ sha256 }),
      now: new Date('2030-01-15T12:31:00.000Z'),
    })
    assert.deepEqual(await expired.helper.run(), { exitCode: 5, stdout: null })
  } finally {
    await area.dispose()
  }
})

test('le helper exécuté réellement refuse un artefact absent ou un SHA divergent, sans rien écrire', async () => {
  const area = await workspace('mlc-helper-spawn')
  try {
    const body = payload()
    await fs.writeFile(area.artifactFile, body, { mode: 0o600 })
    const sha256 = sha256Of(body)

    const wrong = await realRun(area.artifactFile, 'e'.repeat(64))
    assert.notEqual(wrong.code, 0)
    assert.equal(wrong.stdout, '')

    const missing = await realRun(path.join(area.root, 'absent.bin'), sha256)
    assert.notEqual(missing.code, 0)
    assert.equal(missing.stdout, '')
  } finally {
    await area.dispose()
  }
})

test('le point d entrée réel sort en code 2 sur un argv hors contrat', async () => {
  const result = await new Promise((resolve) => {
    execFile(process.execPath, [HELPER, 'apply'], {
      shell: false,
      timeout: 20_000,
      windowsHide: true,
      env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr }))
  })
  assert.equal(result.code, 2)
  assert.equal(result.stdout, '')
})
