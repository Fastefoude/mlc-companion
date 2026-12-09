import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupArtifactExporter } from '../src/backup-artifact-exporter.mjs'

async function withTemporaryDirectory(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-artifact-export-'))
  try {
    return await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function reference(artifactId, content) {
  const sha256 = createHash('sha256').update(content).digest('hex')
  return { artifactId, storageKey: sha256, sha256, byteSize: content.byteLength }
}

test('copie uniquement les artefacts référencés après contrôle taille et SHA-256', async () => {
  await withTemporaryDirectory(async (temporaryRoot) => {
    const sourceRoot = path.join(temporaryRoot, 'source')
    const stagingRoot = path.join(temporaryRoot, 'staging')
    const content = Buffer.from('artefact immuable de smoke', 'utf8')
    const artifact = reference('59b6a3d0-983f-45b7-9d25-7c2602e7b371', content)
    await (await import('node:fs/promises')).mkdir(sourceRoot, { recursive: true })
    await writeFile(path.join(sourceRoot, artifact.storageKey), content)

    const exporter = createBackupArtifactExporter({ sourceRoot })
    const exported = await exporter.exportToStaging({ stagingRoot, artifacts: [artifact] })

    assert.deepEqual(exported, [artifact])
    assert.deepEqual(await readFile(path.join(stagingRoot, 'artifacts', artifact.storageKey)), content)
  })
})

test('annule et nettoie le staging si un artefact est absent ou divergent', async () => {
  await withTemporaryDirectory(async (temporaryRoot) => {
    const sourceRoot = path.join(temporaryRoot, 'source')
    const stagingRoot = path.join(temporaryRoot, 'staging')
    const expected = reference('59b6a3d0-983f-45b7-9d25-7c2602e7b371', Buffer.from('attendu', 'utf8'))
    await (await import('node:fs/promises')).mkdir(sourceRoot, { recursive: true })
    await writeFile(path.join(sourceRoot, expected.storageKey), 'divergent')

    const exporter = createBackupArtifactExporter({ sourceRoot })
    await assert.rejects(
      () => exporter.exportToStaging({ stagingRoot, artifacts: [expected] }),
      /taille ou hash/i,
    )
    await assert.rejects(stat(stagingRoot), { code: 'ENOENT' })
  })
})
