import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createIdentityRetention } from '../src/identity-retention.mjs'

const AGENT_ROOT = '/var/lib/mlc-agent'
const IDENTITY_DIRECTORY = `${AGENT_ROOT}/identity`

function pemPair() {
  const { privateKey } = generateKeyPairSync('ed25519')
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    certificatePem: '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n',
  }
}

async function seed(root, name, { complete = true } = {}) {
  const directory = path.join(root, name)
  await fs.mkdir(directory, { mode: 0o700, recursive: true })
  const material = pemPair()
  await fs.writeFile(path.join(directory, 'private-key.pem'), material.privateKeyPem, { mode: 0o600 })
  if (complete) {
    await fs.writeFile(path.join(directory, 'client-certificate.pem'), material.certificatePem, { mode: 0o600 })
    await fs.writeFile(path.join(directory, 'ca-certificate.pem'), material.certificatePem, { mode: 0o600 })
  }
  return directory
}

function filesystemFor(root) {
  const map = (target) => path.join(root, path.relative(AGENT_ROOT, target))
  return {
    readdir: (directory) => fs.readdir(map(directory)),
    lstat: (target) => fs.lstat(map(target)),
    readFile: (target, encoding) => fs.readFile(map(target), encoding),
    rm: (target, options) => fs.rm(map(target), options),
  }
}

async function workspace(prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`))
  return {
    root,
    filesystem: filesystemFor(root),
    dispose: () => fs.rm(root, { recursive: true, force: true }),
  }
}

async function backdate(directory, seconds) {
  const stamped = new Date(Date.now() - seconds * 1000)
  await fs.utimes(directory, stamped, stamped)
}

test('conserve les rotations les plus récentes et supprime les plus anciennes', async () => {
  const area = await workspace('mlc-retention-keep')
  try {
    await seed(area.root, 'identity')
    const oldest = await seed(area.root, 'identity.previous-a')
    const middle = await seed(area.root, 'identity.previous-b')
    const newest = await seed(area.root, 'identity.previous-c')
    await backdate(oldest, 300)
    await backdate(middle, 200)
    await backdate(newest, 100)

    const outcome = await createIdentityRetention({
      filesystem: area.filesystem,
      identityDirectory: IDENTITY_DIRECTORY,
    }).purge()

    assert.deepEqual(outcome.removed, ['identity.previous-a'])
    assert.deepEqual(outcome.kept, ['identity.previous-c', 'identity.previous-b'])
    assert.deepEqual(outcome.skipped, [])
    await assert.rejects(fs.lstat(path.join(area.root, 'identity.previous-a')), { code: 'ENOENT' })
    for (const survivor of ['identity', 'identity.previous-b', 'identity.previous-c']) {
      assert.equal((await fs.lstat(path.join(area.root, survivor))).isDirectory(), true)
    }
  } finally {
    await area.dispose()
  }
})

test('ne supprime jamais l identité active ni les répertoires de staging', async () => {
  const area = await workspace('mlc-retention-active')
  try {
    const active = await seed(area.root, 'identity')
    const staging = await seed(area.root, 'identity.staging-1')
    await seed(area.root, 'identity.previous-1')
    await backdate(active, 900)
    await backdate(staging, 800)

    const outcome = await createIdentityRetention({
      filesystem: area.filesystem,
      identityDirectory: IDENTITY_DIRECTORY,
      keep: 0,
    }).purge()

    assert.deepEqual(outcome.removed, ['identity.previous-1'])
    assert.deepEqual(outcome.kept, [])
    assert.deepEqual(outcome.skipped, [])
    for (const survivor of ['identity', 'identity.staging-1']) {
      assert.equal((await fs.lstat(path.join(area.root, survivor))).isDirectory(), true)
    }
  } finally {
    await area.dispose()
  }
})

test('conserve et signale un répertoire incomplet ou non horodatable', async () => {
  const area = await workspace('mlc-retention-skip')
  try {
    await seed(area.root, 'identity')
    await seed(area.root, 'identity.previous-partiel', { complete: false })
    const undated = await seed(area.root, 'identity.previous-sans-date')
    await backdate(undated, 500)

    const logical = area.filesystem.lstat
    const withoutTimestamp = {
      ...area.filesystem,
      async lstat(target) {
        const stat = await logical(target)
        if (target.endsWith('identity.previous-sans-date')) {
          return { isDirectory: () => stat.isDirectory(), isSymbolicLink: () => false, mtimeMs: Number.NaN }
        }
        return stat
      },
    }

    const outcome = await createIdentityRetention({
      filesystem: withoutTimestamp,
      identityDirectory: IDENTITY_DIRECTORY,
      keep: 0,
    }).purge()

    assert.deepEqual(outcome.removed, [])
    assert.deepEqual(outcome.kept, [])
    assert.deepEqual([...outcome.skipped].sort(), ['identity.previous-partiel', 'identity.previous-sans-date'])
    for (const survivor of ['identity.previous-partiel', 'identity.previous-sans-date']) {
      assert.equal((await fs.lstat(path.join(area.root, survivor))).isDirectory(), true)
    }
  } finally {
    await area.dispose()
  }
})

test('reste non bloquant lorsqu une suppression échoue', async () => {
  const area = await workspace('mlc-retention-failure')
  try {
    await seed(area.root, 'identity')
    const blocked = await seed(area.root, 'identity.previous-bloque')
    const removable = await seed(area.root, 'identity.previous-libre')
    await backdate(blocked, 300)
    await backdate(removable, 200)

    const failing = {
      ...area.filesystem,
      async rm(target, options) {
        if (target.endsWith('identity.previous-bloque')) {
          const error = new Error('EBUSY')
          error.code = 'EBUSY'
          throw error
        }
        return area.filesystem.rm(target, options)
      },
    }

    const outcome = await createIdentityRetention({
      filesystem: failing,
      identityDirectory: IDENTITY_DIRECTORY,
      keep: 0,
    }).purge()

    assert.deepEqual(outcome.removed, ['identity.previous-libre'])
    assert.deepEqual(outcome.skipped, ['identity.previous-bloque'])
    assert.equal((await fs.lstat(path.join(area.root, 'identity.previous-bloque'))).isDirectory(), true)
  } finally {
    await area.dispose()
  }
})

test('refuse une configuration de purge hors contrat', async () => {
  const area = await workspace('mlc-retention-guard')
  try {
    await assert.rejects(createIdentityRetention({
      filesystem: area.filesystem,
      identityDirectory: '/var/lib/mlc-agent/autre',
    }).purge(), { code: 'MLC_AGENT_IDENTITY_RETENTION_UNAVAILABLE' })

    await assert.rejects(createIdentityRetention({
      filesystem: area.filesystem,
      identityDirectory: IDENTITY_DIRECTORY,
      keep: -1,
    }).purge(), { code: 'MLC_AGENT_IDENTITY_RETENTION_UNAVAILABLE' })

    await assert.rejects(createIdentityRetention({
      filesystem: area.filesystem,
      identityDirectory: IDENTITY_DIRECTORY,
      keep: 1.5,
    }).purge(), { code: 'MLC_AGENT_IDENTITY_RETENTION_UNAVAILABLE' })
  } finally {
    await area.dispose()
  }
})
