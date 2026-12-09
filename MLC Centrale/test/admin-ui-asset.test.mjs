import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { createHealthServer } from '../src/http-server.mjs'

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

/**
 * Les gabarits de `admin-ui.mjs` sont des chaînes : une séquence d'échappement
 * mal écrite (`\n` dans un `confirm`) devient un vrai saut de ligne dans le JS
 * servi. Le module ne se parse plus, **aucun** gestionnaire ne s'attache, et le
 * formulaire de connexion se soumet en GET natif — mot de passe dans l'URL.
 * Vérifier le fichier source ne suffit pas : il faut parser ce qui est servi.
 */
test('le JavaScript d’administration servi est syntaxiquement valide', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: false }) },
  })

  await withServer(server, async (base) => {
    const response = await fetch(`${base}/admin/app.js`)
    assert.equal(response.status, 200)
    const body = await response.text()

    assert.ok(body.includes("$('login-form').addEventListener('submit'"),
      'le script doit attacher le gestionnaire de connexion')
    assert.doesNotThrow(() => new Script(body), 'le JS servi doit se parser sans erreur')
  })
})

test('le formulaire de connexion ne peut pas soumettre en GET si le script échoue', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: false }) },
  })

  await withServer(server, async (base) => {
    const response = await fetch(`${base}/admin`)
    assert.equal(response.status, 200)
    const body = await response.text()

    assert.match(body, /<form id="login-form" method="post"/,
      'sans method="post", un échec du script enverrait les identifiants dans l’URL')
  })
})
