import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

const cookie = 'mlc_operator_session=admin-token'

function administratorSessionStore() {
  return {
    validate: (token) => token === 'admin-token'
      ? { valid: true, login: 'admin', role: 'administrator' }
      : { valid: false },
  }
}

async function withServer(options, work) {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: administratorSessionStore(),
    ...options,
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function post(base, path, body, { authenticated = true } = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authenticated ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body ?? {}),
  })
}

test('POST /api/system/restart répond 202 et déclenche le superviseur', async () => {
  let restarts = 0
  const audits = []
  await withServer({
    auditLog: { append: async (entry) => audits.push(entry) },
    requestRestart: () => { restarts += 1 },
  }, async (base) => {
    const response = await post(base, '/api/system/restart')
    assert.equal(response.status, 202)
    assert.deepEqual(await response.json(), { restarting: true })
    assert.equal(restarts, 1)
    assert.equal(audits.at(-1).action, 'system.restart')
  })
})

test('POST /api/system/restart sans superviseur est refusé explicitement', async () => {
  await withServer({}, async (base) => {
    const response = await post(base, '/api/system/restart')
    assert.equal(response.status, 501)
    assert.equal((await response.json()).error, 'redemarrage_non_supporte')
  })
})

test('POST /api/system/restart exige une session administrateur', async () => {
  let restarts = 0
  await withServer({ requestRestart: () => { restarts += 1 } }, async (base) => {
    const response = await post(base, '/api/system/restart', {}, { authenticated: false })
    assert.equal(response.status, 401)
    assert.equal(restarts, 0)
  })
})

function credentialStoreFake({ passwordOk = true } = {}) {
  const calls = []
  return {
    calls,
    store: {
      async verifyPassword(password) {
        calls.push(['verifyPassword', password])
        return passwordOk
      },
      async setCredentials(input) {
        calls.push(['setCredentials', input])
      },
    },
  }
}

test('changer le login exige le mot de passe actuel et conserve le mot de passe', async () => {
  const fake = credentialStoreFake()
  const audits = []
  await withServer({
    credentialStore: fake.store,
    auditLog: { append: async (entry) => audits.push(entry) },
  }, async (base) => {
    const response = await post(base, '/api/operator/credentials', {
      login: 'operateur2',
      currentPassword: 'motdepasse-actuel',
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { login: 'operateur2', passwordChanged: false })
    assert.deepEqual(fake.calls, [
      ['verifyPassword', 'motdepasse-actuel'],
      ['setCredentials', { login: 'operateur2', password: 'motdepasse-actuel' }],
    ])
    assert.equal(audits.at(-1).action, 'operator.credentials.updated')
    assert.equal(audits.at(-1).result, 'success')
  })
})

test('changer le mot de passe refuse un mot de passe actuel incorrect', async () => {
  const fake = credentialStoreFake({ passwordOk: false })
  await withServer({ credentialStore: fake.store }, async (base) => {
    const response = await post(base, '/api/operator/credentials', {
      password: 'nouveau-mot-de-passe-long',
      currentPassword: 'faux',
    })
    assert.equal(response.status, 401)
    assert.equal((await response.json()).error, 'mot_de_passe_actuel_invalide')
    assert.equal(fake.calls.some((call) => call[0] === 'setCredentials'), false,
      'aucune écriture ne doit avoir lieu si le mot de passe actuel est faux')
  })
})

test('un nouveau mot de passe trop court est refusé avant toute vérification', async () => {
  const fake = credentialStoreFake()
  await withServer({ credentialStore: fake.store }, async (base) => {
    const response = await post(base, '/api/operator/credentials', {
      password: 'court',
      currentPassword: 'motdepasse-actuel',
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'mot_de_passe_invalide')
    assert.equal(fake.calls.length, 0)
  })
})

test('un identifiant invalide est refusé', async () => {
  const fake = credentialStoreFake()
  await withServer({ credentialStore: fake.store }, async (base) => {
    const response = await post(base, '/api/operator/credentials', {
      login: 'avec espace',
      currentPassword: 'motdepasse-actuel',
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'identifiant_invalide')
  })
})

test('sans aucun changement demandé, la requête est rejetée', async () => {
  const fake = credentialStoreFake()
  await withServer({ credentialStore: fake.store }, async (base) => {
    const response = await post(base, '/api/operator/credentials', { currentPassword: 'motdepasse-actuel' })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'aucun_changement')
  })
})
