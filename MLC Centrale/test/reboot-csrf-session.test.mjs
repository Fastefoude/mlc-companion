import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'
import { createOperatorSessionStore } from '../src/operator-session-store.mjs'
import { serveAdminAsset } from '../src/admin-ui.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'

async function invoke(server, { method = 'POST', url, headers = {}, body = '' }) {
  const request = Readable.from([Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, headers: {}, body: '' }
  await new Promise((resolve) => {
    const response = {
      writeHead(statusCode, responseHeaders) {
        result.statusCode = statusCode
        result.headers = responseHeaders ?? {}
        if (statusCode === 204 && result.headers['Set-Cookie'] === undefined) resolve()
      },
      end(chunk = '') { result.body += chunk; resolve() },
      once() {},
      off() {},
    }
    server.emit('request', request, response)
  })
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}

function sessionCookieOf(response) {
  const raw = response.headers['Set-Cookie']
  assert.equal(typeof raw, 'string', 'Set-Cookie attendu')
  const match = /mlc_operator_session=([^;]+)/.exec(raw)
  assert.ok(match, 'cookie de session attendu')
  return `mlc_operator_session=${match[1]}`
}

function asset(path) {
  let body = null
  const handled = serveAdminAsset({ url: path }, { writeHead() {}, end(value) { body = value } })
  assert.equal(handled, true)
  return body
}

test('le jeton CSRF naît avec la session, reste lié à elle et meurt à la déconnexion', () => {
  let counter = 0
  const store = createOperatorSessionStore({
    createToken: () => `session-${++counter}`,
    createCsrfToken: () => `csrf-${++counter}`,
  })
  const first = store.create({ login: 'admin', role: 'administrator' })
  const second = store.create({ login: 'admin', role: 'administrator' })

  assert.equal(first, 'session-1')
  assert.equal(store.csrf(first), 'csrf-2')
  assert.equal(store.csrf(second), 'csrf-4')
  assert.notEqual(store.csrf(first), store.csrf(second), 'chaque session a son propre jeton')

  assert.equal(store.verifyCsrf(first, 'csrf-2'), true)
  assert.equal(store.verifyCsrf(first, 'csrf-4'), false, 'jeton d’une autre session refusé')
  assert.equal(store.verifyCsrf(first, 'invalide'), false)
  assert.equal(store.verifyCsrf(first, ''), false)
  assert.equal(store.verifyCsrf('session-inconnue', 'csrf-2'), false)
  assert.equal(store.verifyCsrf(first, null), false)

  const rotated = store.rotateCsrf(first)
  assert.equal(rotated, 'csrf-5')
  assert.equal(store.verifyCsrf(first, 'csrf-2'), false, 'l’ancien jeton est invalidé')
  assert.equal(store.verifyCsrf(first, rotated), true)

  assert.equal(store.revoke(first), true)
  assert.equal(store.csrf(first), null)
  assert.equal(store.verifyCsrf(first, rotated), false, 'la déconnexion invalide le jeton')
  assert.equal(store.rotateCsrf(first), null)
})

test('l’endpoint CSRF authentifié ne délivre le jeton qu’au porteur de la session', async () => {
  const store = createOperatorSessionStore()
  const server = createHealthServer({
    database: { ping: async () => true },
    credentialStore: { authenticate: async ({ login, password }) => login === 'admin' && password === 'secret' },
    sessionStore: store,
  })

  const anonymous = await invoke(server, { method: 'GET', url: '/api/admin/csrf' })
  assert.equal(anonymous.statusCode, 401)
  assert.equal(anonymous.body.includes('csrfToken'), false)

  const login = await invoke(server, {
    url: '/api/operator/session',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login: 'admin', password: 'secret' }),
  })
  assert.equal(login.statusCode, 201)
  const cookie = sessionCookieOf(login)

  const issued = await invoke(server, { method: 'GET', url: '/api/admin/csrf', headers: { cookie } })
  assert.equal(issued.statusCode, 200)
  assert.equal(typeof issued.json.csrfToken, 'string')
  assert.ok(issued.json.csrfToken.length >= 32)
  assert.equal(issued.headers['Cache-Control'], 'no-store')

  const otherLogin = await invoke(server, {
    url: '/api/operator/session',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login: 'admin', password: 'secret' }),
  })
  const otherCookie = sessionCookieOf(otherLogin)
  const otherIssued = await invoke(server, { method: 'GET', url: '/api/admin/csrf', headers: { cookie: otherCookie } })
  assert.notEqual(otherIssued.json.csrfToken, issued.json.csrfToken, 'un jeton par session')

  const delegated = store.create({ login: 'lecteur', role: 'reader' })
  const refused = await invoke(server, { method: 'GET', url: '/api/admin/csrf', headers: { cookie: `mlc_operator_session=${delegated}` } })
  assert.equal(refused.statusCode, 403)
  assert.deepEqual(refused.json, { error: 'acces_refuse' })
})

test('la route reboot-push refuse jeton absent, invalide ou d’une autre session et accepte le sien', async () => {
  const store = createOperatorSessionStore()
  const pushes = []
  const fetchFn = async (url, options = {}) => {
    pushes.push({ url, options })
    return { status: 202, async json() { return { accepted: true } } }
  }
  const server = createHealthServer({
    database: { ping: async () => true },
    credentialStore: { authenticate: async () => true },
    sessionStore: store,
    enrollmentRepository: { getRebootChannel: async () => ({ baseUrl: 'http://192.168.1.50:3000', token: 'a'.repeat(64) }) },
    fetchFn,
    verifyCsrf: ({ session, token }) => store.verifyCsrf(session?.token, token),
  })

  const login = await invoke(server, {
    url: '/api/operator/session',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login: 'admin', password: 'secret' }),
  })
  const cookie = sessionCookieOf(login)
  const issued = await invoke(server, { method: 'GET', url: '/api/admin/csrf', headers: { cookie } })
  const ownToken = issued.json.csrfToken
  const otherToken = store.csrf(store.create({ login: 'admin', role: 'administrator' }))

  const url = `/api/admin/devices/${DEVICE_ID}/reboot-push`
  const base = { cookie, 'content-type': 'application/json' }

  const missing = await invoke(server, { url, headers: base })
  assert.equal(missing.statusCode, 403)
  assert.deepEqual(missing.json, { error: 'csrf_invalide' })

  const invalid = await invoke(server, { url, headers: { ...base, 'x-mlc-csrf': 'invalide' } })
  assert.equal(invalid.statusCode, 403)
  assert.deepEqual(invalid.json, { error: 'csrf_invalide' })

  const foreign = await invoke(server, { url, headers: { ...base, 'x-mlc-csrf': otherToken } })
  assert.equal(foreign.statusCode, 403)
  assert.deepEqual(foreign.json, { error: 'csrf_invalide' })
  assert.equal(pushes.length, 0, 'aucun push ne doit partir sans CSRF valide')

  const accepted = await invoke(server, { url, headers: { ...base, 'x-mlc-csrf': ownToken } })
  assert.equal(accepted.statusCode, 200)
  assert.deepEqual(accepted.json, { ok: true, accepted: true, servercomStatus: 202 })
  assert.equal(pushes.length, 1)
  assert.equal(pushes[0].url, 'http://192.168.1.50:3000/api/reboot')
})

test('la déconnexion invalide le jeton CSRF émis', async () => {
  const store = createOperatorSessionStore()
  const server = createHealthServer({
    database: { ping: async () => true },
    credentialStore: { authenticate: async () => true },
    sessionStore: store,
  })
  const login = await invoke(server, {
    url: '/api/operator/session',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login: 'admin', password: 'secret' }),
  })
  const cookie = sessionCookieOf(login)
  const issued = await invoke(server, { method: 'GET', url: '/api/admin/csrf', headers: { cookie } })
  assert.equal(issued.statusCode, 200)

  const logout = await invoke(server, { method: 'DELETE', url: '/api/operator/session', headers: { cookie } })
  assert.equal(logout.statusCode, 204)

  const afterLogout = await invoke(server, { method: 'GET', url: '/api/admin/csrf', headers: { cookie } })
  assert.equal(afterLogout.statusCode, 401)
  assert.equal(store.verifyCsrf(cookie.slice('mlc_operator_session='.length), issued.json.csrfToken), false)
})

function createRebootUiHarness({ rebootOutcomes = [{ status: 200, ok: true, data: { ok: true, accepted: true, servercomStatus: 202 } }] } = {}) {
  const handlers = {}
  const calls = []
  let csrfIssued = 0
  let rebootAttempt = 0
  const targets = {
    textContent: '',
    querySelector: () => ({ value: DEVICE_ID }),
    replaceChildren() {},
    append() {},
  }
  const nodes = {
    'reboot-targets': targets,
    'reboot-push-form': { addEventListener(type, handler) { assert.equal(type, 'submit'); handlers.push = handler } },
    'reboot-result': { textContent: '' },
  }
  const document = {
    getElementById: (id) => nodes[id] ?? null,
    createElement: () => ({ append() {} }),
    createTextNode: (value) => ({ value }),
  }
  const respond = (ok, status, data) => ({ ok, status, async json() { return data } })
  const fetchDouble = async (url, options = {}) => {
    calls.push({ url, options })
    if (url === '/api/devices?limit=100&offset=0') {
      return respond(true, 200, { items: [{ id: DEVICE_ID, displayName: 'Pi test', archivedAt: null }] })
    }
    if (url === '/api/admin/csrf') {
      csrfIssued += 1
      return respond(true, 200, { csrfToken: `csrf-ui-${csrfIssued}` })
    }
    if (url === `/api/admin/devices/${DEVICE_ID}/reboot-push`) {
      const outcome = rebootOutcomes[rebootAttempt] ?? rebootOutcomes[rebootOutcomes.length - 1]
      rebootAttempt += 1
      return respond(outcome.ok, outcome.status, outcome.data)
    }
    throw new Error(`appel inattendu: ${url}`)
  }
  return { handlers, calls, nodes, run: () => new vm.Script(asset('/admin/reboot-ui.js')).runInNewContext({ document, fetch: fetchDouble }) }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

test('l’UI reboot récupère le jeton via l’endpoint et l’injecte sans saisie manuelle', async () => {
  const harness = createRebootUiHarness()
  harness.run()
  await flush()

  await harness.handlers.push({ preventDefault() {} })
  await flush()

  const csrfCall = harness.calls.find((call) => call.url === '/api/admin/csrf')
  assert.ok(csrfCall, 'le jeton doit être récupéré automatiquement')
  assert.equal(csrfCall.options.credentials, 'same-origin')

  const post = harness.calls.find((call) => call.url === `/api/admin/devices/${DEVICE_ID}/reboot-push`)
  assert.equal(post.options.headers['x-mlc-csrf'], 'csrf-ui-1')
  assert.equal(post.options.headers['content-type'], undefined)
  assert.equal(harness.calls.some((call) => call.url === '/api/admin/csrf' && call.options.method === 'POST'), false)
})

test('l’UI reboot renouvelle le jeton sur 403 csrf_invalide et rejoue la requête', async () => {
  const harness = createRebootUiHarness({
    rebootOutcomes: [
      { status: 403, ok: false, data: { error: 'csrf_invalide' } },
      { status: 200, ok: true, data: { ok: true, accepted: true, servercomStatus: 202 } },
    ],
  })
  harness.run()
  await flush()

  await harness.handlers.push({ preventDefault() {} })
  await flush()

  const csrfCalls = harness.calls.filter((call) => call.url === '/api/admin/csrf')
  assert.equal(csrfCalls.length, 2, 'le jeton doit être redemandé après un refus')
  const posts = harness.calls.filter((call) => call.url === `/api/admin/devices/${DEVICE_ID}/reboot-push`)
  assert.equal(posts.length, 2)
  assert.equal(posts[0].options.headers['x-mlc-csrf'], 'csrf-ui-1')
  assert.equal(posts[1].options.headers['x-mlc-csrf'], 'csrf-ui-2')
})

test('la page admin ne contient plus de champ de saisie manuelle du jeton CSRF', () => {
  const page = asset('/admin')
  const script = asset('/admin/reboot-ui.js')
  assert.doesNotMatch(page, /reboot-csrf/)
  assert.doesNotMatch(page, /Jeton CSRF/)
  assert.doesNotMatch(script, /csrf\.value/)
  assert.doesNotMatch(script, /reboot-csrf/)
  assert.match(script, /\/api\/admin\/csrf/)
  assert.match(script, /x-mlc-csrf/)
})
