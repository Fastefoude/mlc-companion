import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = path.join(projectRoot, 'scripts', 'backup-retention.mjs')

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function runCommand(args, environment) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env: environment, windowsHide: true })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', (code) => resolve({
      code,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }))
  })
}

async function createBackupRoot() {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-retention-command-'))
  const backupRoot = path.join(temporaryRoot, 'backups')
  const artifactRoot = path.join(temporaryRoot, 'active-artifacts')
  const keyFile = path.join(temporaryRoot, 'backup.key')
  await mkdir(backupRoot)
  await mkdir(artifactRoot)
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
  const crypto = createBackupCrypto({ keyFile })
  const backups = []
  for (let index = 0; index < 16; index += 1) {
    const backupId = randomUUID()
    const createdAt = `2026-11-${String(28 - index).padStart(2, '0')}T12:00:00.000Z`
    const directory = path.join(backupRoot, backupId)
    const dump = Buffer.from(`dump-${index}`, 'utf8')
    const manifest = createBackupManifest({
      backupId,
      createdAt,
      migrationNames: ['001_initial_schema.sql'],
      dump: { sha256: sha256(dump), byteSize: dump.byteLength },
      artifacts: [],
    })
    const manifestPlaintext = Buffer.from(JSON.stringify(manifest), 'utf8')
    const receipt = {
      formatVersion: 1,
      backupId,
      verifiedAt: '2026-11-28T13:00:00.000Z',
      verificationLevel: 'staging-restore',
      manifestSha256: sha256(manifestPlaintext),
    }
    await mkdir(path.join(directory, 'artifacts'), { recursive: true })
    await writeFile(path.join(directory, 'postgres.dump.aesgcm'), crypto.encrypt(dump))
    await writeFile(path.join(directory, 'manifest.json.aesgcm'), crypto.encrypt(manifestPlaintext))
    await writeFile(path.join(directory, 'verification.json.aesgcm'), crypto.encrypt(Buffer.from(JSON.stringify(receipt), 'utf8')))
    backups.push({ backupId, createdAt })
  }
  await mkdir(path.join(backupRoot, '.incoming-investigation'))
  return { temporaryRoot, backupRoot, artifactRoot, keyFile, backups }
}

test('la commande locale prépare un plan sec, refuse --apply incomplet puis supprime seulement après confirmation', async () => {
  const fixture = await createBackupRoot()
  const environment = {
    ...process.env,
    MLC_BACKUP_ROOT: fixture.backupRoot,
    MLC_BACKUP_KEY_FILE: fixture.keyFile,
    MLC_ARTIFACT_STORAGE_ROOT: fixture.artifactRoot,
  }
  try {
    const preview = await runCommand([], environment)
    assert.equal(preview.code, 0)
    const previewResult = JSON.parse(preview.stdout)
    assert.equal(previewResult.mode, 'dry-run')
    assert.equal(previewResult.deletable.length, 2)
    await access(path.join(fixture.backupRoot, previewResult.deletable[0].backupId))

    const refused = await runCommand(['--apply'], environment)
    assert.equal(refused.code, 2)
    assert.match(refused.stderr, /--confirm-delete/)
    await access(path.join(fixture.backupRoot, previewResult.deletable[0].backupId))

    const applied = await runCommand(['--apply', '--confirm-delete'], environment)
    assert.equal(applied.code, 0)
    const appliedResult = JSON.parse(applied.stdout)
    assert.equal(appliedResult.mode, 'apply')
    assert.equal(appliedResult.deleted.length, 2)
    for (const backupId of appliedResult.deleted) {
      await assert.rejects(access(path.join(fixture.backupRoot, backupId)), { code: 'ENOENT' })
    }
    await access(path.join(fixture.backupRoot, '.incoming-investigation'))
    assert.equal((await readFile(fixture.keyFile)).byteLength, 32)
  } finally {
    await rm(fixture.temporaryRoot, { recursive: true, force: true })
  }
})
