import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOperatorCredentialStore } from '../src/operator-credential-store.mjs'

async function createTemporaryStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mlc-central-auth-'))
  const filePath = join(directory, 'credentials.json')
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { filePath, store: createOperatorCredentialStore({ filePath }) }
}

test('le credential store écrit un hash scrypt et vérifie les identifiants après recréation', async (t) => {
  const { filePath, store } = await createTemporaryStore(t)

  await store.setCredentials({ login: 'operator', password: 'mot-de-passe-local-solide' })

  const serialized = await readFile(filePath, 'utf8')
  assert.match(serialized, /"version":1/)
  assert.match(serialized, /"passwordHash":"scrypt\$/)
  assert.doesNotMatch(serialized, /mot-de-passe-local-solide/)

  const reloaded = createOperatorCredentialStore({ filePath })
  assert.equal(await reloaded.verifyLogin('operator'), true)
  assert.equal(await reloaded.verifyPassword('mot-de-passe-local-solide'), true)
  assert.equal(await reloaded.verifyPassword('mauvais-mot-de-passe'), false)
  assert.equal(await reloaded.verifyLogin('admin'), false)

  if (process.platform !== 'win32') {
    assert.equal((await stat(filePath)).mode & 0o777, 0o600)
  }
})

test('le credential store refuse un mot de passe trop court', async (t) => {
  const { store } = await createTemporaryStore(t)

  await assert.rejects(
    store.setCredentials({ login: 'operator', password: 'court' }),
    /12 caractères/,
  )
})

test('le credential store authentifie seulement la paire identifiant et mot de passe valide', async (t) => {
  const { store } = await createTemporaryStore(t)
  await store.setCredentials({ login: 'operator', password: 'mot-de-passe-local-solide' })

  assert.equal(await store.authenticate({ login: 'operator', password: 'mot-de-passe-local-solide' }), true)
  assert.equal(await store.authenticate({ login: 'inconnu', password: 'mot-de-passe-local-solide' }), false)
  assert.equal(await store.authenticate({ login: 'operator', password: 'mauvais-mot-de-passe' }), false)
})

test('le credential store crée le répertoire parent externe avant l’écriture atomique', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mlc-central-auth-parent-'))
  const filePath = join(directory, 'secrets', 'operator.json')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = createOperatorCredentialStore({ filePath })

  await store.setCredentials({ login: 'operator', password: 'mot-de-passe-local-solide' })

  assert.equal(await store.isConfigured(), true)
})
