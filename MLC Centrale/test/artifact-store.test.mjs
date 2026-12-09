import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createArtifactStore } from '../src/artifact-store.mjs'

async function withTemporaryDirectory(work) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-central-artifact-store-'))
  try {
    await work(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function readStream(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

test('importe un fichier local dans un stockage immuable adressé par SHA-256', async () => {
  await withTemporaryDirectory(async (directory) => {
    const sourcePath = path.join(directory, 'release.tar.gz')
    const storageRoot = path.join(directory, 'artifacts')
    const content = Buffer.from('artefact MLC de test\n', 'utf8')
    await writeFile(sourcePath, content)
    const sha256 = createHash('sha256').update(content).digest('hex')
    const store = createArtifactStore({ storageRoot })

    const imported = await store.importFile({ sourcePath })

    assert.deepEqual(imported, {
      sha256,
      byteSize: content.byteLength,
      storageKey: sha256,
      alreadyPresent: false,
    })
    assert.deepEqual(await readFile(path.join(storageRoot, sha256)), content)
  })
})

test('réimporte le même contenu sans le dupliquer ni écraser le stockage immuable', async () => {
  await withTemporaryDirectory(async (directory) => {
    const sourcePath = path.join(directory, 'release.tar.gz')
    const storageRoot = path.join(directory, 'artifacts')
    await writeFile(sourcePath, 'contenu stable')
    const store = createArtifactStore({ storageRoot })

    const first = await store.importFile({ sourcePath })
    const second = await store.importFile({ sourcePath })

    assert.equal(second.sha256, first.sha256)
    assert.equal(second.storageKey, first.storageKey)
    assert.equal(second.alreadyPresent, true)
  })
})

test('refuse une source absente sans créer d artefact', async () => {
  await withTemporaryDirectory(async (directory) => {
    const store = createArtifactStore({ storageRoot: path.join(directory, 'artifacts') })

    await assert.rejects(
      store.importFile({ sourcePath: path.join(directory, `inexistant-${randomUUID()}`) }),
      /source d’artefact inaccessible/i,
    )
  })
})

test('ouvre seulement un artefact immuable dont la taille et le SHA-256 correspondent aux métadonnées autorisées', async () => {
  await withTemporaryDirectory(async (directory) => {
    const sourcePath = path.join(directory, 'release.tar.gz')
    const storageRoot = path.join(directory, 'artifacts')
    const content = Buffer.from('distribution contrôlée MLC\n', 'utf8')
    await writeFile(sourcePath, content)
    const store = createArtifactStore({ storageRoot })
    const imported = await store.importFile({ sourcePath })

    const opened = await store.openVerifiedReadStream({
      storageKey: imported.storageKey, sha256: imported.sha256, byteSize: imported.byteSize,
    })

    assert.equal(opened.byteSize, content.byteLength)
    assert.deepEqual(await readStream(opened.stream), content)
    await assert.rejects(
      store.openVerifiedReadStream({ ...imported, byteSize: imported.byteSize + 1 }),
      /taille ou hash/i,
    )
  })
})
